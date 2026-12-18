import { readFileSync, renameSync, writeFileSync, mkdirSync, existsSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import {
  AgentWorkflowRunner,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  agentStep,
  defineWorkflow,
  inputStep,
  outputStep,
  toolStep
} from "@future-agi/omega-core";
import { createCrewTools, logLine } from "./tools.mjs";
import { crewModel } from "./model.mjs";

export const plannerSpec = (model) => ({
  id: "shift-planner",
  name: "Shift planner",
  instructions: [
    "You are the planner of an autonomous night-shift maintenance crew working on a JavaScript/TypeScript repository.",
    "You receive a scan of the repository: test status, build status, TODO/FIXME inventory, static-analysis issues from SonarQube Cloud, the file layout, and branches the crew already has open.",
    "Pick ONE small, safe, high-value maintenance task a coding agent can finish in minutes: fixing a real bug, resolving a static-analysis issue, completing a small documented TODO, adding missing test coverage for one function, or improving docs where they are wrong or missing.",
    "Rules: never pick work on files named in an already-open crew branch; never refactor broadly; never change dependencies; prefer SonarQube issues over style nits; if tests or the build are failing, fixing that is the only task.",
    "Answer in EXACTLY this format, three lines, no preamble:",
    "TASK: <one sentence describing the change>",
    "BRANCH: <short-kebab-case-branch-suffix>",
    "INSTRUCTIONS: <precise step-by-step instructions for the coding agent, naming exact files>"
  ].join(" "),
  model: model.id,
  tools: []
});

export function nightCycleWorkflow(model) {
  return defineWorkflow({
    id: "night-cycle",
    name: "Night-shift cycle",
    steps: [
      inputStep(),
      toolStep("scan", "scan_repo", { arguments: {} }),
      agentStep("plan", plannerSpec(model), {
        input: "Here is the repository scan as JSON. Pick tonight's next task.\n\n{{nodes.scan.content}}"
      }),
      toolStep("delegate", "delegate_fix", {
        arguments: {
          taskId: "{{input.cycleId}}",
          instructions: "{{nodes.plan.content}}",
          branch: "noctua/{{input.cycleId}}"
        }
      }),
      toolStep("verify", "verify_integrate", {
        arguments: {
          taskId: "{{input.cycleId}}",
          branch: "noctua/{{input.cycleId}}",
          summary: "autonomous fix for {{input.cycleId}}"
        }
      }),
      toolStep("cleanup", "cleanup_worktree", { arguments: { taskId: "{{input.cycleId}}" } }),
      outputStep("final", { inputFrom: "nodes.verify.content" })
    ]
  }).workflow;
}

function checkpointSaver(dir, logFile) {
  return (event) => {
    if (event.kind !== "workflow.checkpointed") return;
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "checkpoint.json");
    writeFileSync(`${file}.tmp`, JSON.stringify({ workflowRunId: event.workflowRunId, checkpoint: event.checkpoint }));
    renameSync(`${file}.tmp`, file);
    appendFileSync(join(dir, "checkpoints.jsonl"), JSON.stringify({
      at: new Date().toISOString(), phase: event.checkpoint.phase,
      superstep: event.checkpoint.superstep, next: event.checkpoint.nextNodeIds
    }) + "\n");
    logLine(logFile, { type: "checkpoint", superstep: event.checkpoint.superstep, next: event.checkpoint.nextNodeIds });
  };
}

export function createRunner({ targetRepo, runsDir, logFile, cycleDir }) {
  const model = crewModel();
  const tools = new ToolRegistry();
  for (const definition of createCrewTools({ targetRepo, runsDir, logFile })) tools.register(definition);
  const runtime = new OmegaRuntime({ tools, providers: new ProviderRegistry().register(model) });
  return new AgentWorkflowRunner({
    runtime,
    agents: [plannerSpec(model)],
    onEvent: checkpointSaver(cycleDir, logFile)
  });
}

/**
 * Run one night cycle, resuming from a saved checkpoint when the last attempt died mid-cycle.
 * This is the pull-the-plug contract: SIGKILL the process at any moment and the next start
 * picks up exactly after the last completed step instead of redoing it.
 */
export async function runCycle({ targetRepo, runsDir, logFile, cycleId }) {
  const cycleDir = join(runsDir, "cycles", cycleId);
  const checkpointFile = join(cycleDir, "checkpoint.json");
  const model = crewModel();
  const runner = createRunner({ targetRepo, runsDir, logFile, cycleDir });
  const workflow = nightCycleWorkflow(model);
  if (existsSync(checkpointFile)) {
    const { checkpoint } = JSON.parse(readFileSync(checkpointFile, "utf8"));
    if (checkpoint.phase !== "completed" && checkpoint.phase !== "finished") {
      logLine(logFile, { type: "resume", cycleId, superstep: checkpoint.superstep, next: checkpoint.nextNodeIds });
      const result = await runner.resume(workflow, { input: { cycleId } }, { checkpoint });
      return { resumed: true, status: result.status, output: result.output, steps: result.steps?.map((s) => s.nodeId) };
    }
  }
  const result = await runner.run(workflow, { input: { cycleId } });
  return { resumed: false, status: result.status, output: result.output, steps: result.steps?.map((s) => s.nodeId) };
}
