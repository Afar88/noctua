#!/usr/bin/env node
/**
 * The night runner. Loops cycles until the shift ends, each cycle one checkpointed
 * Omega workflow run: scan -> plan -> delegate to Tirion -> verify -> integrate.
 *
 * Usage:
 *   node src/crew.mjs --target /path/to/repo --hours 7
 *   node src/crew.mjs --target /path/to/repo --once          # one cycle (smoke test)
 *
 * Pull-the-plug contract: kill -9 this process at any moment. Restart it with the
 * same --target and it resumes the interrupted cycle from its last checkpoint
 * before starting new cycles. Nothing is lost, nothing is done twice.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { runCycle } from "./workflow.mjs";
import { logLine } from "./tools.mjs";

function arg(flag, fallback) {
  const index = process.argv.indexOf(flag);
  return index === -1 ? fallback : process.argv[index + 1];
}
const hasFlag = (flag) => process.argv.includes(flag);

const targetRepo = resolve(arg("--target", process.cwd()));
const runsDir = join(targetRepo, "runs", "noctua");
const logFile = join(runsDir, "noctua-log.jsonl");
const stateFile = join(runsDir, "state.json");
mkdirSync(runsDir, { recursive: true });

const shiftHours = Number(arg("--hours", "7"));
const once = hasFlag("--once");
const cyclePauseSeconds = Number(arg("--pause", "1500"));

function loadState() {
  if (existsSync(stateFile)) return JSON.parse(readFileSync(stateFile, "utf8"));
  return { startedAt: new Date().toISOString(), cyclesCompleted: 0, prsOpened: [], cycles: [] };
}

function saveState(state) {
  writeFileSync(`${stateFile}.tmp`, JSON.stringify(state, null, 2));
  renameSync(`${stateFile}.tmp`, stateFile);
}

function nextCycleId(state) {
  const night = state.startedAt.slice(0, 10).replaceAll("-", "");
  return `cycle-${night}-${String(state.cyclesCompleted + 1).padStart(3, "0")}`;
}

function unfinishedCycle() {
  const cyclesDir = join(runsDir, "cycles");
  if (!existsSync(cyclesDir)) return null;
  for (const dir of readdirSync(cyclesDir).sort()) {
    const checkpointFile = join(cyclesDir, dir, "checkpoint.json");
    if (!existsSync(checkpointFile)) return dir; // started but never checkpointed once
    try {
      const { checkpoint } = JSON.parse(readFileSync(checkpointFile, "utf8"));
      const finished = checkpoint.phase === "completed" || checkpoint.phase === "finished" ||
        (Array.isArray(checkpoint.nextNodeIds) && checkpoint.nextNodeIds.length === 0 && checkpoint.phase !== "failed" && checkpoint.superstep > 0);
      if (!finished) return dir;
    } catch {
      return dir;
    }
  }
  return null;
}

async function main() {
  const state = loadState();
  const shiftEnd = new Date(state.startedAt).getTime() + shiftHours * 3600 * 1000;
  logLine(logFile, { type: "shift-start", targetRepo, shiftHours, pid: process.pid });
  console.log(`noctua online — target ${targetRepo}, shift ${shiftHours}h, pid ${process.pid}`);

  // resume a cycle the last process died inside, before anything else
  const orphaned = unfinishedCycle();
  if (orphaned) {
    console.log(`found interrupted cycle ${orphaned} — resuming from its checkpoint`);
    logLine(logFile, { type: "plug-restored", cycleId: orphaned });
    const result = await runCycle({ targetRepo, runsDir, logFile, cycleId: orphaned });
    logLine(logFile, { type: "cycle-end", cycleId: orphaned, status: result.status, resumed: true });
    state.cycles.push({ cycleId: orphaned, status: result.status, resumed: true });
    state.cyclesCompleted += 1;
  }

  while (true) {
    if (!once && Date.now() > shiftEnd) break;
    const cycleId = nextCycleId(state);
    console.log(`[${new Date().toISOString()}] starting ${cycleId}`);
    logLine(logFile, { type: "cycle-start", cycleId });
    try {
      const result = await runCycle({ targetRepo, runsDir, logFile, cycleId });
      logLine(logFile, { type: "cycle-end", cycleId, status: result.status });
      state.cycles.push({ cycleId, status: result.status });
      if (result.output?.pr) state.prsOpened.push(result.output.pr);
    } catch (error) {
      logLine(logFile, { type: "cycle-error", cycleId, error: String(error.message).slice(0, 500) });
      state.cycles.push({ cycleId, status: "error", error: String(error.message).slice(0, 200) });
    }
    state.cyclesCompleted += 1;
    saveState(state);
    if (once) break;
    console.log(`cycle done (${state.cyclesCompleted}). pausing ${cyclePauseSeconds}s`);
    await new Promise((resolveWait) => setTimeout(resolveWait, cyclePauseSeconds * 1000));
  }
  saveState(state);
  logLine(logFile, { type: "shift-end", cycles: state.cyclesCompleted, prs: state.prsOpened.length });
  console.log(`shift over: ${state.cyclesCompleted} cycles, ${state.prsOpened.length} PRs opened`);
}

main().catch((error) => {
  logLine(logFile, { type: "crew-crash", error: String(error.stack || error).slice(0, 1000) });
  console.error(error);
  process.exit(1);
});
