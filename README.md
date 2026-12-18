# noctua

An autonomous night-shift maintenance crew for a JavaScript/TypeScript repository.
While you sleep, AI agents scan the repo, pick tech-debt tasks, hand them to a coding
agent in a sandboxed git worktree, verify the result — and open a pull request only
when the checks pass. Nothing is merged until CI and the SonarQube quality gate pass.

Built for the **Night Shift** hackathon (WeMakeDevs × SonarSource × Future AGI):

- **Omega** (Future AGI) runs the crew: a checkpointed, crash-safe agent workflow.
- **Tirion** (SonarSource) is the coding worker: every fix is delegated to
  `tirion --prompt` running headlessly inside a supervised worktree.
- **SonarQube Cloud** is the quality gate: the scanner reads open issues from the
  SonarQube API, the planner prioritizes them, and no PR merges unless the gate is green.

## What the agents do

One **cycle** is one checkpointed Omega workflow run:

```
scan ──▶ plan ──▶ delegate ──▶ verify ──▶ integrate ──▶ cleanup
```

1. **scan** — a tool step collects the repository's vital signs: test and build
   status, the TODO/FIXME inventory, open SonarQube Cloud issues, the file layout,
   and the branches the crew already has open.
2. **plan** — the planner agent (an Omega agent on Gemini) reads the scan and picks
   exactly one small, safe, high-value task. Failing tests or a failing build always
   win; otherwise SonarQube issues come before style nits. It never picks work that
   overlaps a branch the crew already has open.
3. **delegate** — the task is handed to the Tirion coding agent, which works
   headlessly (`tirion --prompt`) in a fresh git worktree on a `noctua/*` branch.
   Tirion never touches your main checkout.
4. **verify** — the crew runs the project's tests and build inside the worktree.
   Only when they pass does it commit, push the branch and open a pull request.
   A failed gate means the diff is discarded — silently and safely.
5. **integrate/cleanup** — the worktree is removed; the branch and PR stay for a
   human (and CI, and the SonarQube quality gate) to review.

The **crew runner** (`src/crew.mjs`) loops cycles for the length of the shift
(default 7 hours), writing every event to `runs/noctua/noctua-log.jsonl` —
that file is the run log of the night.

## Pull the plug

The crew is built to survive being killed. Omega checkpoints the workflow to disk
after every superstep, before the next one starts. So:

```
kill -9 <crew-pid>        # at any moment, mid-task, mid-anything
node src/crew.mjs ...     # start it again
```

On restart the runner finds the interrupted cycle, resumes it from its last
completed step — the scan isn't repeated, the plan isn't re-made, money and work
aren't spent twice — and then continues with new cycles. The recovery is in the
run log as `plug-restored` / `resume` events.

## The morning report

`runs/noctua/state.json` plus the JSONL run log record every cycle: what was
scanned, what was planned, how long Tirion worked, what passed or failed the gate,
and which PRs were opened. `docs/MORNING-REPORT.md` is generated from them.

## Running it yourself

Requirements: Node.js 22.18+, the Tirion CLI (`tirion`) on PATH with a configured
model, and a Gemini API key in `GEMINI_API_KEY` for the Omega planner.

```bash
npm install
node src/crew.mjs --target /path/to/any/repo --hours 7
```

Useful flags: `--once` (a single cycle, for a smoke test), `--pause <seconds>`
between cycles.

Optional SonarQube integration: drop `.sonarcloud.json` (`{"projectKey": "...",
"organization": "..."}`) into the target repo and export `SONAR_TOKEN`, and the
scanner includes open SonarQube issues in every scan.

## Layout

- `src/crew.mjs` — the night runner: the loop, the resume logic, the run log
- `src/workflow.mjs` — the Omega workflow: steps, agents, checkpointing
- `src/tools.mjs` — the deterministic tools: scan, delegate, verify, cleanup
- `src/model.mjs` — the model wiring for the Omega planner
- `test/` — node:test unit tests
- `runs/` — night logs, cycle checkpoints, worktrees (git-ignored)
