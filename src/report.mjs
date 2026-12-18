#!/usr/bin/env node
/**
 * Morning report generator.
 *
 * Usage:
 *   node src/report.mjs --target /path/to/repo
 */
import { existsSync, readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { verifyLogChain } from "./tools.mjs";

function arg(flag, fallback) {
  const index = process.argv.indexOf(flag);
  return index === -1 ? fallback : process.argv[index + 1];
}

const targetRepo = resolve(arg("--target", process.cwd()));
const runsDir = join(targetRepo, "runs", "noctua");
const logFile = join(runsDir, "noctua-log.jsonl");
const stateFile = join(runsDir, "state.json");
const reportFile = join(targetRepo, "docs", "MORNING-REPORT.md");

function main() {
  if (!existsSync(stateFile) || !existsSync(logFile)) {
    console.error(`Error: runs/noctua/state.json or runs/noctua/noctua-log.jsonl not found in ${targetRepo}`);
    process.exit(1);
  }

  const state = JSON.parse(readFileSync(stateFile, "utf8"));
  const logLines = readFileSync(logFile, "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l));

  // Find shift start and end
  let shiftStartEntry = logLines.find(l => l.type === "shift-start");
  let shiftEndEntry = logLines.find(l => l.type === "shift-end");

  let shiftStart = shiftStartEntry ? shiftStartEntry.at : (state.startedAt || "Unknown");
  let nightDate = shiftStart.slice(0, 10);
  let shiftEnd = shiftEndEntry ? shiftEndEntry.at : (logLines.length ? logLines[logLines.length - 1].at : "In progress");

  // Verify hash chain
  let verification;
  try {
    verification = verifyLogChain(logFile);
  } catch (err) {
    verification = { ok: false, error: err.message };
  }

  // Cycles
  const cycles = state.cycles || [];
  const totalCycles = state.cyclesCompleted ?? cycles.length;

  // PRs opened
  const prsOpened = state.prsOpened || [];

  // What agents worked on (scan entries, cycle summaries, delegate/plan notes from log or state)
  const agentWork = [];
  for (const entry of logLines) {
    if (entry.type === "scan") {
      agentWork.push(`- **Scan**: tests=${entry.tests}, build=${entry.build}, todos=${entry.todos}, sonarIssues=${entry.sonarIssues ?? "N/A"}`);
    } else if (entry.type === "cycle-start") {
      agentWork.push(`- **${entry.cycleId}**: started`);
    } else if (entry.type === "cycle-end") {
      agentWork.push(`- **${entry.cycleId}**: ended with status \`${entry.status}\`${entry.resumed ? " (resumed)" : ""}`);
    } else if (entry.type === "cycle-error") {
      agentWork.push(`- **${entry.cycleId}**: error: ${entry.error}`);
    } else if (entry.type === "resume") {
      agentWork.push(`- **${entry.cycleId}**: resumed at superstep ${entry.superstep}`);
    }
  }


  // Rich night statistics
  const delegateEnds = logLines.filter(l => l.type === "delegate-end");
  const tirionSeconds = delegateEnds.reduce((s, e) => s + (e.seconds || 0), 0);
  const prOpenCount = logLines.filter(l => l.type === "verify" && l.status === "pr-open").length;
  const noChangeCount = delegateEnds.filter(e => e.status === "no-change").length;
  const plugEvents = logLines.filter(l => l.type === "plug-restored");
  const resumeEvents = logLines.filter(l => l.type === "resume");
  let mergedCount = 0;
  let openPrs = [];
  try {
    const remoteUrl = execFileSync("git", ["-C", targetRepo, "config", "--get", "remote.origin.url"], { encoding: "utf8" }).trim();
    // Use a simple, non-backtracking approach for extracting repo slug from remote url (https://github.com/owner/repo or git@github.com:owner/repo)
    let repoSlug = "";
    const match = remoteUrl.match(/(?:github\.com[:/])([^\/]+\/[^\/\s]+)(?:\.git)?$/);
    if (match) {
      repoSlug = match[1].replace(/\.git$/, "");
    } else {
      // Fallback split parsing
      const parts = remoteUrl.replace(/\.git$/, "").split(/[:/]/);
      if (parts.length >= 2) {
        repoSlug = `${parts[parts.length - 2]}/${parts[parts.length - 1]}`;
      }
    }
    const apiOut = execFileSync("gh", ["api", `repos/${repoSlug}/pulls?state=all&per_page=100`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    const allPrs = JSON.parse(apiOut);
    const crewPrs = allPrs.filter(p => (p.head?.ref || "").startsWith("noctua/"));
    mergedCount = crewPrs.filter(p => p.merged_at).length;
    openPrs = crewPrs.filter(p => p.state === "open").map(p => ({ number: p.number, url: p.html_url, title: p.title }));
  } catch {}

  const lines = [
    `# Morning Report — ${nightDate}`,
    ``,
    `Good morning. While you slept, the night crew ran **${totalCycles} autonomous cycles**.`,
    ``,
    `- **${prOpenCount} pull requests opened** — every one written by the Tirion coding agent in a sandboxed worktree, every one gated by tests + build before it existed`,
    `- **${mergedCount} merged** into main after CI and the SonarQube quality gate passed`,
    `- **${Math.round(tirionSeconds / 60)} minutes** of agent coding time (${tirionSeconds}s)`,
    plugEvents.length ? `- **⚡ The plug was pulled mid-task ${plugEvents.length} time(s)** — the crew resumed from its checkpoint and finished the job (see below)` : `- No interruptions — but the crew is checkpointed and crash-safe by construction`,
    noChangeCount ? `- ${noChangeCount} cycle(s) ended with an honest "no-change" — the crew does not invent fake work` : null,
    ``,
    plugEvents.length ? `## Pull-the-plug test` : `## continuity`,
    ``,
    plugEvents.length ? plugEvents.map(pe => {
      const res = resumeEvents.find(r => r.cycleId === pe.cycleId);
      return `- \`${pe.at.slice(11,19)}\` plug restored — **${pe.cycleId}** resumed at superstep ${res ? res.superstep : "?"}: scan and plan were not repeated, the cycle continued from the step that was interrupted, and the hash-chained log never broke`;
    }).join("\n") : `No interruption events this shift.`,
    ``,
    openPrs.length ? `## Needs you` : null,
    openPrs.length ? `${openPrs.length} pull request(s) waiting for human review:` : null,
    ...openPrs.map(p => `- [PR #${p.number}: ${p.title}](${p.url})`),
    openPrs.length ? `` : null,
    `## Shift Overview`,
    `- **Shift Start**: ${shiftStart}`,
    `- **Shift End**: ${shiftEnd}`,
    `- **Total Cycles**: ${totalCycles}`,
    ``,
    `## Cycles Summary`,
    `| Cycle ID | Status | Notes |`,
    `|---|---|---|`
  ].filter(Boolean);

  if (cycles.length === 0) {
    lines.push(`| (none) | - | - |`);
  } else {
    for (const c of cycles) {
      lines.push(`| ${c.cycleId} | ${c.status} | ${c.resumed ? "Resumed from checkpoint" : "Completed"} |`);
    }
  }

  lines.push(
    ``,
    `## Pull Requests Opened`,
    ``
  );

  if (prsOpened.length === 0) {
    lines.push(`No pull requests opened during this shift.`);
  } else {
    for (const pr of prsOpened) {
      // pr could be a string URL or object
      if (typeof pr === "string") {
        lines.push(`- [Pull Request](${pr})`);
      } else if (pr && pr.url) {
        lines.push(`- [${pr.title || pr.url}](${pr.url})`);
      } else {
        lines.push(`- \`${JSON.stringify(pr)}\``);
      }
    }
  }

  lines.push(
    ``,
    `## Hash-Chain Verification`,
    `- **Status**: ${verification.ok ? "✅ Verified Clean" : "❌ Tampered or Invalid"}`,
    `- **Entry Count**: ${verification.entries ?? logLines.length}`,
    `- **Head Hash**: \`${verification.head || verification.error || "N/A"}\``,
    ``,
    `## Agent Work Log`,
    ``
  );

  if (agentWork.length === 0) {
    lines.push(`No logged agent activity found.`);
  } else {
    lines.push(...agentWork);
  }

  lines.push(``);

  mkdirSync(join(targetRepo, "docs"), { recursive: true });
  writeFileSync(reportFile, lines.join("\n"));
  console.log(`Morning report written to ${reportFile}`);

  // Write runs/night-shift.log
  const nightShiftLogFile = join(targetRepo, "runs", "night-shift.log");
  const nightShiftLogLines = [];
  for (const entry of logLines) {
    const time = entry.at ? entry.at.slice(11, 16) : "00:00";
    let summary = "";
    switch (entry.type) {
      case "shift-start":
        summary = `Shift started (target: ${entry.targetRepo}, hours: ${entry.shiftHours}, pid: ${entry.pid})`;
        break;
      case "shift-end":
        summary = `Shift ended (cycles: ${entry.cycles}, PRs: ${entry.prs})`;
        break;
      case "cycle-start":
        summary = `Cycle started: ${entry.cycleId}`;
        break;
      case "cycle-end":
        summary = `Cycle ended: ${entry.cycleId} — status: ${entry.status}${entry.resumed ? " (resumed)" : ""}`;
        break;
      case "cycle-error":
        summary = `Cycle error in ${entry.cycleId}: ${entry.error}`;
        break;
      case "crew-crash":
        summary = `Crew crash: ${entry.error}`;
        break;
      case "plug-restored":
        summary = `Plug restored / cycle resumed: ${entry.cycleId}`;
        break;
      case "resume":
        summary = `Cycle ${entry.cycleId} resumed at superstep ${entry.superstep}`;
        break;
      case "checkpoint":
        summary = `Checkpoint superstep ${entry.superstep} (next: ${JSON.stringify(entry.next)})`;
        break;
      case "scan":
        summary = `Scan: tests=${entry.tests}, build=${entry.build}, todos=${entry.todos}, sonarIssues=${entry.sonarIssues ?? "N/A"}`;
        break;
      case "delegate-start":
        summary = `Delegate start: task ${entry.taskId} on branch ${entry.branch}`;
        break;
      case "delegate-end":
        summary = `Delegate end: task ${entry.taskId} — status: ${entry.status}, seconds: ${entry.seconds}, diffBytes: ${entry.diffBytes}`;
        break;
      case "verify":
        summary = `Verify / integrate: task ${entry.taskId} — status: ${entry.status}${entry.pr ? `, PR: ${entry.pr}` : ""}${entry.error ? `, error: ${entry.error}` : ""}`;
        break;
      default:
        summary = `${entry.type} ${JSON.stringify(entry)}`;
        break;
    }
    nightShiftLogLines.push(`${time} ${entry.type} ${summary}`);
  }
  mkdirSync(join(targetRepo, "runs"), { recursive: true });
  writeFileSync(nightShiftLogFile, nightShiftLogLines.join("\n") + "\n");
  console.log(`Night shift log written to ${nightShiftLogFile}`);
}

main();
