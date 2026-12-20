# noctua

**Agents that work the night shift — and prove it.**

Noctua is an autonomous maintenance crew for a JavaScript/TypeScript repository.
While you sleep, AI agents scan the repo, pick tech-debt tasks, hand them to a
coding agent inside a sandboxed git worktree, verify the result — and open a pull
request only when the checks pass. Nothing is merged until CI and the SonarQube
quality gate pass. If you pull the plug mid-task, the crew resumes exactly where
it stopped. And every claim it makes is backed by a hash-chained, tamper-evident
run log.
**[▶ Demo video — 2:58](https://youtu.be/hvPnVizl6es)** — the night shift, the plug test, the receipts.

Built for the **Night Shift** hackathon (WeMakeDevs × SonarSource × Future AGI).

- **Omega** (Future AGI) runs the crew: a checkpointed, crash-safe agent workflow.
- **Tirion** (SonarSource) is the coding worker: every fix is delegated to
  `tirion` running headlessly inside a supervised worktree.
- **SonarQube Cloud** is the brain, not a checkbox: its issue feed *is* the task
  queue, and its quality gate decides what may merge.

## The first night — receipts

Overnight on December 18–19 the crew ran unsupervised on **its own codebase** —
the agents' night work improves the very system running them:

- **19 autonomous cycles** across 17.4 hours, zero human intervention
- **14 pull requests opened** (9 merged) — every one written by Tirion in a sandbox,
  every one gated by tests + build before it existed
- The very first cycle **fixed a real SonarQube security issue** in the CI
  workflow (`npm ci` → `npm ci --ignore-scripts`,
  [PR #3](https://github.com/Afar88/noctua/pull/3)) — the scanner read the
  issue feed, the planner prioritized it, the gate went green when it merged
- **Pull-the-plug test**: the crew was `kill -9`'d 12 seconds into Tirion
  writing code. On restart it logged `plug-restored` and resumed cycle-004 at
  step 4 of 7 — scan and plan were not repeated — and finished the job
  ([PR #6](https://github.com/Afar88/noctua/pull/6))
- Some cycles end with an honest `no-change` — the crew does not invent fake work

Evidence you can check yourself:

| Artifact | Where |
|---|---|
| Run log (hash-chained JSONL) | [`runs/noctua/noctua-log.jsonl`](runs/noctua/noctua-log.jsonl) |
| Human-readable night log | [`runs/night-shift.log`](runs/night-shift.log) |
| Morning report | [`docs/MORNING-REPORT.md`](docs/MORNING-REPORT.md) |
| SonarQube project (gate passing on main) | [sonarcloud.io/project/overview?id=Afar88_noctua](https://sonarcloud.io/project/overview?id=Afar88_noctua) |
| The crew's pull requests | [github.com/Afar88/noctua/pulls](https://github.com/Afar88/noctua/pulls) |
| Demo video (2:58) | [youtu.be/hvPnVizl6es](https://youtu.be/hvPnVizl6es) |

Verify the log yourself — if a single byte of history was edited, the chain breaks:

```bash
node verify.mjs
```

Zero dependencies — no install needed, it runs on a fresh clone.

## What the agents do

One **cycle** is one checkpointed Omega workflow run:

```
scan ──▶ plan ──▶ delegate ──▶ verify ──▶ cleanup
```

1. **scan** — a deterministic tool step collects the repository's vital signs:
   test and build status, the TODO/FIXME inventory, **open SonarQube Cloud
   issues**, the file layout, and the branches the crew already has open.
2. **plan** — the planner agent (an Omega agent) reads the scan and picks exactly
   one small, safe, high-value task. Failing tests or a failing build always win;
   otherwise SonarQube issues come before style nits. It never picks work that
   overlaps a branch the crew already has open.
3. **delegate** — the task is handed to the Tirion coding agent, working
   headlessly in a fresh git worktree on a `noctua/*` branch. Tirion never
   touches your main checkout.
4. **verify** — the crew installs deps and runs the project's tests and build
   inside the worktree. Only when they pass does it commit, push the branch and
   open a pull request. A failed gate means the diff is discarded — silently
   and safely.
5. **cleanup** — the worktree is removed; the branch and PR stay for a human
   (and CI, and the SonarQube quality gate) to review. *You* decide what merges.

The **crew runner** (`src/crew.mjs`) loops cycles for the length of the shift,
writing every event to `runs/noctua/noctua-log.jsonl` — that file is the run log
of the night.

## Pull the plug

The crew is built to survive being killed. Omega checkpoints the workflow to disk
after every superstep, before the next one starts:

```bash
kill -9 <crew-pid>        # at any moment, mid-task, mid-anything
node src/crew.mjs ...     # start it again
```

On restart the runner finds the interrupted cycle, resumes it from its last
completed step — the scan isn't repeated, the plan isn't re-made, money and work
aren't spent twice — then continues with new cycles. The recovery is in the run
log as `plug-restored` / `resume` events.

## Tamper-evident receipts

![Verifying the hash chain — 264 entries, any edit to history breaks it](docs/shots/chain-verify.png)

Every line of the run log carries the SHA-256 of the line before it, back to a
genesis hash. Edit, delete or reorder any event and verification fails. The
morning report verifies the chain before quoting a single number — agents don't
get graded on their own word.

## The morning report

`docs/MORNING-REPORT.md` is generated from the log and the live GitHub state:
cycles, PRs opened and merged, minutes of agent coding time, the plug-test
highlight, the PRs that need a human, and the hash-chain verification. A
plain-text rendering of the night (`runs/night-shift.log`, one line per event)
is written alongside it.

```bash
npm install   # once — the report needs the Omega packages
node src/report.mjs --target /path/to/repo
```

## Running it yourself

Requirements: Node.js 22.18+, the Tirion CLI (`tirion`) on PATH with a configured
model, and a Gemini API key in `GEMINI_API_KEY` for the Omega planner.

```bash
npm install
node src/crew.mjs --target /path/to/any/repo --hours 7
```

Useful flags: `--once` (a single cycle, for a smoke test), `--pause <seconds>`
between cycles (default 1500).

Optional SonarQube integration: drop `.sonarcloud.json` (`{"projectKey": "...",
"organization": "..."}`) into the target repo and export `SONAR_TOKEN`, and the
scanner includes open SonarQube issues in every scan — the planner will
prioritize them, closing the loop.

## Layout

- `src/crew.mjs` — the night runner: the loop, the resume logic, the run log
- `src/workflow.mjs` — the Omega workflow: steps, agents, checkpointing
- `src/tools.mjs` — the deterministic tools: scan, delegate, verify, cleanup
- `src/model.mjs` — the model wiring for the Omega planner
- `omega.agent.json` — the planner's Omega agent spec
- `test/` — node:test unit tests (several written by the crew itself)
- `runs/` — night logs, cycle checkpoints, worktrees
- `docs/MORNING-REPORT.md` — the generated morning report

## Honest limitations

- The planner occasionally loses a cycle to a transient model-stream error;
  the crew logs it and moves on — cycles are cheap by design
- On resume, the in-flight step re-runs from its start (Omega checkpoints at
  step boundaries), so a killed delegate step does its minutes over — but never
  the whole night
- Pull requests wait for a human. That is the point.
