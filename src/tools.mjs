import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tool } from "@future-agi/omega-core";

const run = promisify(execFile);
const MAX_BUFFER = { maxBuffer: 32 * 1024 * 1024 };

async function sh(file, args, cwd) {
  const { stdout, stderr } = await run(file, args, { cwd, ...MAX_BUFFER, timeout: 20 * 60 * 1000 });
  return { stdout: stdout.trim(), stderr: stderr.trim() };
}

import { createHash } from "node:crypto";

const GENESIS = "0".repeat(64);

/**
 * Append one event to the run log as a hash-chained JSON line: every entry carries
 * the sha256 of the line before it, so a log claiming hours of autonomous work can
 * be verified — no entry can be inserted, removed or reordered after the fact
 * without breaking the chain. `verify_log` in test/ checks a whole file.
 */
export function logLine(logFile, entry) {
  mkdirSync(dirname(logFile), { recursive: true });
  let prev = GENESIS;
  if (existsSync(logFile)) {
    const lines = readFileSync(logFile, "utf8").trim().split("\n").filter(Boolean);
    if (lines.length) prev = createHash("sha256").update(lines[lines.length - 1]).digest("hex");
  }
  const line = JSON.stringify({ at: new Date().toISOString(), prev, ...entry });
  appendFileSync(logFile, line + "\n");
}

export function verifyLogChain(logFile) {
  const lines = readFileSync(logFile, "utf8").trim().split("\n").filter(Boolean);
  let expect = GENESIS;
  for (const [index, line] of lines.entries()) {
    const parsed = JSON.parse(line);
    if (parsed.prev !== expect) return { ok: false, brokenAt: index };
    expect = createHash("sha256").update(line).digest("hex");
  }
  return { ok: true, entries: lines.length, head: expect };
}

/** Tools the workflow steps call. Everything here is deterministic plumbing; the thinking is in agents. */
export function createCrewTools({ targetRepo, runsDir, logFile }) {
  const scanRepo = tool({
    name: "scan_repo",
    description: "Scan the target repository: failing or missing tests, TODO/FIXME comments, lint errors, SonarQube Cloud issues, recent git activity.",
    inputSchema: {},
    execute: async () => {
      const scan = { at: new Date().toISOString(), repo: targetRepo };
      // 1. test/build status
      try {
        await sh("npm", ["test", "--if-present"], targetRepo);
        scan.tests = "passing";
      } catch (error) {
        scan.tests = "failing";
        scan.testOutput = String(error.stdout || error.message).slice(-3000);
      }
      try {
        await sh("npm", ["run", "build", "--if-present"], targetRepo);
        scan.build = "passing";
      } catch (error) {
        scan.build = "failing";
        scan.buildOutput = String(error.stdout || error.message).slice(-2000);
      }
      // 2. TODO/FIXME inventory
      try {
        const { stdout } = await sh("sh", ["-c", "grep -rn --include='*.mjs' --include='*.js' --include='*.ts' --include='*.tsx' --include='*.md' -E 'TODO|FIXME|HACK' src docs README.md 2>/dev/null | grep -v node_modules | head -30"], targetRepo);
        scan.todos = stdout.split("\n").filter(Boolean);
      } catch {
        scan.todos = [];
      }
      // 3. SonarQube Cloud issues, when configured
      const sonarConfigPath = join(targetRepo, ".sonarcloud.json");
      if (existsSync(sonarConfigPath) && process.env.SONAR_TOKEN) {
        try {
          const { projectKey, organization } = JSON.parse(readFileSync(sonarConfigPath, "utf8"));
          const query = `componentKeys=${encodeURIComponent(projectKey)}&organization=${encodeURIComponent(organization)}&resolved=false&ps=20`;
          const { stdout } = await sh("curl", ["-sf", "-u", `${process.env.SONAR_TOKEN}:`, `https://sonarcloud.io/api/issues/search?${query}`], targetRepo);
          const data = JSON.parse(stdout);
          scan.sonarIssues = (data.issues || []).map((issue) => ({
            key: issue.key, rule: issue.rule, severity: issue.severity, message: issue.message,
            component: issue.component, line: issue.line, type: issue.type
          }));
          scan.sonarIssueCount = data.total ?? scan.sonarIssues.length;
        } catch (error) {
          scan.sonarError = String(error.message).slice(0, 300);
        }
      }
      // 4. open branches the crew already has out
      try {
        const { stdout } = await sh("git", ["branch", "-a", "--list", "*noctua/**"], targetRepo);
        scan.openCrewBranches = stdout.split("\n").map((line) => line.trim()).filter(Boolean);
      } catch {
        scan.openCrewBranches = [];
      }
      // 5. repo shape so the planner knows what exists
      try {
        const { stdout } = await sh("sh", ["-c", "find src docs -type f 2>/dev/null | head -40; echo ---; ls"], targetRepo);
        scan.files = stdout;
      } catch {
        scan.files = "";
      }
      logLine(logFile, { type: "scan", tests: scan.tests, build: scan.build, todos: scan.todos?.length ?? 0, sonarIssues: scan.sonarIssueCount ?? null });
      return scan;
    }
  });

  const delegateFix = tool({
    name: "delegate_fix",
    description: "Hand one coding task to the Tirion coding agent in a fresh git worktree, and return the diff it produced.",
    inputSchema: { taskId: "string", instructions: "string", branch: "string" },
    execute: async ({ taskId, instructions, branch }) => {
      const worktree = join(runsDir, "worktrees", taskId);
      mkdirSync(join(runsDir, "worktrees"), { recursive: true });
      const result = { taskId, branch, worktree };
      // a previous crashed attempt may have left the worktree directory and the branch behind:
      // clear both so a re-run of this step starts clean and produces equivalent work
      if (existsSync(worktree)) {
        await sh("git", ["worktree", "remove", "--force", worktree], targetRepo).catch(async () => {
          await sh("rm", ["-rf", worktree], targetRepo).catch(() => {});
          await sh("git", ["worktree", "prune"], targetRepo).catch(() => {});
        });
        result.recovered = true;
      }
      try {
        await sh("git", ["fetch", "origin", "main"], targetRepo).catch(() => {});
        const { stdout: remotes } = await sh("git", ["remote"], targetRepo);
        const base = remotes.split("\n").includes("origin") ? "origin/main" : "main";
        await sh("git", ["worktree", "add", "-b", branch, worktree, base], targetRepo);
      } catch (error) {
        // branch already exists from the crashed run: restart it from the base instead
        try {
          await sh("git", ["branch", "-D", branch], targetRepo);
          const { stdout: remotes } = await sh("git", ["remote"], targetRepo);
          const base = remotes.split("\n").includes("origin") ? "origin/main" : "main";
          await sh("git", ["worktree", "add", "-b", branch, worktree, base], targetRepo);
          result.reused = true;
        } catch (error2) {
          result.status = "worktree-failed";
          result.error = String(error2.message).slice(0, 400);
          return result;
        }
      }
      const prompt = [
        "You are the night-shift coding agent working in a git worktree of the repository at the current directory.",
        "Make exactly this change, nothing more:",
        "",
        instructions,
        "",
        "Rules: keep the change small and focused; follow existing code style; do not commit; do not touch files outside the described scope; when done, reply with one line: DONE and a one-sentence summary."
      ].join("\n");
      logLine(logFile, { type: "delegate-start", taskId, branch });
      const startedAt = Date.now();
      try {
        const tirionHome = process.env.HOME;
        const defaultPath = process.env.PATH || "/usr/local/bin:/usr/bin:/bin";
        const { stdout } = await sh("sh", ["-c", `cd "${worktree}" && PATH="${tirionHome}/.local/bin:${defaultPath}" timeout 1500 tirion --prompt ${JSON.stringify(prompt)} 2>/dev/null`], targetRepo);
        result.tirionTail = stdout.slice(-1500);
      } catch (error) {
        result.status = "tirion-failed";
        result.error = String(error.message).slice(0, 400);
        return result;
      }
      result.tirionSeconds = Math.round((Date.now() - startedAt) / 1000);
      // collect the diff
      try {
        await sh("git", ["add", "-A"], worktree);
        const { stdout: diff } = await sh("git", ["diff", "--cached", "--stat"], worktree);
        result.diffStat = diff;
        const { stdout: diffFull } = await sh("git", ["diff", "--cached"], worktree);
        result.diffBytes = diffFull.length;
        result.status = result.diffBytes > 0 ? "diff-ready" : "no-change";
      } catch (error) {
        result.status = "diff-failed";
        result.error = String(error.message).slice(0, 300);
      }
      logLine(logFile, { type: "delegate-end", taskId, status: result.status, seconds: result.tirionSeconds, diffBytes: result.diffBytes });
      return result;
    }
  });

  const verifyAndIntegrate = tool({
    name: "verify_integrate",
    description: "In the worktree: run the project's checks. Only when they pass, commit, push the branch and open a pull request. Nothing is merged unless checks pass.",
    inputSchema: { taskId: "string", branch: "string", summary: "string" },
    execute: async ({ taskId, branch, summary }) => {
      const worktree = join(runsDir, "worktrees", taskId);
      const result = { taskId, branch };
      if (!existsSync(worktree)) {
        result.status = "no-worktree";
        return result;
      }
      // verification gate: install deps in the fresh worktree, then run the project's checks
      let gateOutput = "";
      let passed = true;
      try {
        await sh("npm", ["install", "--prefer-offline", "--no-audit", "--no-fund", "--loglevel=error"], worktree);
        gateOutput += "install: pass\n";
      } catch (error) {
        gateOutput += `install: FAIL ${String(error.message).slice(0, 200)}\n`;
        result.gate = gateOutput.trim();
        result.status = "checks-failed";
        logLine(logFile, { type: "verify", taskId, status: result.status });
        return result;
      }
      for (const [name, args] of [["test", ["test", "--if-present"]], ["build", ["run", "build", "--if-present"]]]) {
        try {
          await sh("npm", args, worktree);
          gateOutput += `${name}: pass\n`;
        } catch (error) {
          passed = false;
          gateOutput += `${name}: FAIL ${String(error.stderr || error.message).slice(-500)}\n`;
        }
      }
      result.gate = gateOutput.trim();
      if (!passed) {
        result.status = "checks-failed";
        logLine(logFile, { type: "verify", taskId, status: result.status });
        return result;
      }
      // commit + push + PR
      try {
        const { stdout: pending } = await sh("git", ["diff", "--cached", "--name-only"], worktree);
        if (!pending.trim()) {
          result.status = "no-change";
          return result;
        }
        await sh("git", ["config", "user.email", "noctua@users.noreply.github.com"], worktree);
        await sh("git", ["config", "user.name", "noctua"], worktree);
        await sh("git", ["add", "-A"], worktree);
        try {
          await sh("git", ["commit", "-m", `noctua: ${summary}\n\nAutonomous night-shift change. Verified: tests + build pass in the agent worktree.`], worktree);
        } catch (error) {
          result.status = "integrate-failed";
          result.stage = "commit";
          result.error = String(error.stderr || error.message).slice(0, 500);
          logLine(logFile, { type: "verify", taskId, status: result.status, stage: result.stage, error: result.error });
          return result;
        }
        await sh("git", ["push", "-u", "origin", branch, "--force"], worktree);
        const { stdout: remoteUrl } = await sh("git", ["remote", "get-url", "origin"], worktree);
        const match = /github\.com[/:]([^/]+\/[^/.]+)/.exec(remoteUrl);
        const repoSlug = match ? match[1].replace(/\.git$/, "") : "";
        const prBody = [
          "Autonomous night-shift crew change.",
          "",
          `- Task: ${taskId}`,
          "- Built by the Tirion coding agent inside a supervised worktree",
          "- Verification gate passed (tests + build) before this PR was opened",
          "- Nothing merges until CI and the SonarQube quality gate pass"
        ].join("\n");
        const { stdout: prOut } = await sh("gh", ["api", `repos/${repoSlug}/pulls`,
          "-f", `title=noctua: ${summary}`.slice(0, 70),
          "-f", `body=${prBody}`,
          "-f", `head=${branch}`,
          "-f", "base=main"], worktree);
        const parsed = JSON.parse(prOut);
        result.pr = parsed.html_url;
        result.status = "pr-open";
      } catch (error) {
        result.status = "integrate-failed";
        result.error = String(error.stderr || error.message).slice(0, 500);
      }
      logLine(logFile, { type: "verify", taskId, status: result.status, pr: result.pr, stage: result.stage, error: result.error });
      return result;
    }
  });

  const cleanupWorktree = tool({
    name: "cleanup_worktree",
    description: "Remove the worktree for a finished task, keeping the branch if a PR is open.",
    inputSchema: { taskId: "string" },
    execute: async ({ taskId }) => {
      const worktree = join(runsDir, "worktrees", taskId);
      try {
        await sh("git", ["worktree", "remove", "--force", worktree], targetRepo);
        return { removed: true };
      } catch (error) {
        return { removed: false, error: String(error.message).slice(0, 200) };
      }
    }
  });

  return [scanRepo, delegateFix, verifyAndIntegrate, cleanupWorktree];
}
