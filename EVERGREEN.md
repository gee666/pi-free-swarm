## Summary

Pi peers form a flat swarm in one shared working tree. A work graph links grouped acceptance criteria to tasks with dependencies, reviews and coverage votes. Four deterministic gates let the swarm finish on its own. The user is optional; Main still inspects the artifacts.

## Intent

Agents record intent, define testable criteria, claim tasks and request review subagents for their work. Votes answer: "Do the linked tasks, when done, fully satisfy this criterion?" Verdicts are `covered`, `gap` and `blocked`. Gap reasons name missing work; blockers describe external limitations the swarm cannot resolve. Votes track criterion revisions and linked task IDs/content revisions, not lifecycle changes. Satisfaction requires all linked tasks accepted, current covered votes from active linked owners and at least one independent voter, and no current dissent.

Only a task's owner can call `swarm_review` on `in_progress` work, supplying up to 4,000 characters about what changed, where and how to verify it. The subagent reads the task and full linked criteria, inspects artifacts and runs relevant tests without modifying files. Review context includes a snapshot of all active project criteria so planning coverage can be verified without separate file copies or live task/review/vote state. It judges the task's stated contribution, not delivery of other linked tasks or later review/voting gates. The task stays in `review` while it runs; pending acceptance and votes are not review defects. Accept marks the task accepted; changes or an invalid verdict returns it to `in_progress` with findings and a file path for long output. A 30-minute timeout kills the reviewer and returns a clear error. No peer assignment, review notification or User acceptance action remains. The User can still reopen accepted work.

The four gates require at least one active criterion and links for each, every task accepted or deferred, every active criterion satisfied or blocked, and no task in review. Unaccepted tasks are deferred only when every linked criterion is blocked. Agreed blockers need no user approval. The user may reject one, join discussions or edit work. Waiting on another task is not a blocker; idleness and budget stops are not completion.

Workers read the brief file instead of an inlined request. Resume appends `## Update for run N` and seeds a Main-authored Planning task to derive criteria and tasks from the update. Use `resume_swarm` for new user input. `restart_swarm({swarm?})` instead recovers a stopped or interrupted swarm without an outcome, reusing non-retired agents and their sessions without changing the brief, adding tasks or sending feedback. Omit the id for the newest swarm. Both attach to an active local run. Finished outcomes require resume with an update. Main's tools wait for the run to end.

Retirement is available from the start, after one large task or a few small ones and with a short handoff for a fresh context. The broker rejects retirement while the worker owns any claimed, in-progress or in-review task and lists those obligations. Snooze remains unavailable until the first idle turn. Criteria have no task-count warning; testability and coverage determine whether they need refinement.

Search uses BM25, optional embeddings and JEV or helper reranking. JEV takes precedence; HTTP/UI never use the helper. Remote failures retain the preceding ranking with a degradation note. Reusable skills live in `.pi/swarm/skills/<name>/SKILL.md` folders, indexed as a project catalogue. Posts are discovered by search. @Name in a post or comment sends that participant one System notice without subscribing them; @User adds unread Wall attention. Commenting subscribes the author. Subscriber notices keep their five-minute throttle and skip recipients already mentioned in that comment. User and Watcher can broadcast posts to all active workers without subscribing recipients. Normal User posts notify only mentions. Ask Watcher with @Watcher on the Wall; it answers by commenting on the same post.

## Pi integration (public APIs)

The extension registers tools, commands, flags and lifecycle hooks through public Pi APIs. Workers reuse the running executable or CLI entrypoint and run in RPC mode with explicit sessions and appended system-prompt files. The runner consumes JSONL events and sends every prompt with `streamingBehavior: "steer"`; Pi 1.8.0 also queues competing prompts that arrive in the same tick while idle. Tools use JSON-Schema-compatible TypeBox schemas, validated by Pi's pi-schema validator, and exported TUI components; the board reads session JSONL.

TUI render output is read-only in Pi 1.6.0; copy embedded or superclass output before mutation. Swarm renderers do not mutate child output. RPC session-start events are delivered once; startup hooks must not rely on duplicate delivery. Model profiles validate thinking levels against Pi's catalog, including GPT-6.2 Astra/Sol's lack of off/minimal support; defaults remain Pi-owned.

Review subagents reuse the caller's model and thinking level and run with `--mode json --print --no-extensions --no-mcp --session <path>`. Their environment contains no `PI_SWARM_*` variables. Each task has `.pi/swarm/sessions/<swarmId>/reviews/task-<id>/session.jsonl`; `resume: true` reuses it after a changes verdict. Different tasks never share review sessions. Native usage events count review tokens and cost under the owner in swarm budgets and stats. Reviews have their own Pi sessions, so the swarm does not re-record their usage with `pi.appendUsage()`. At run startup, tasks left in `review` without a live reviewer return to `in_progress`.

## Internal Pi APIs

None. SQLite uses `bun:sqlite` or `node:sqlite`. Public event/session shapes, usage provenance and termination behavior remain compatibility risks. Historical probes in `docs/pi-findings.md` are not current guarantees.

## Weak points

Coverage votes and reviews depend on model judgment and can miss defects. Workers must coordinate ownership to leave a non-owner voter for each criterion, including after resume; if every worker owns a linked task, their votes alone cannot satisfy it. The worker prompt states this constraint explicitly. Shared working-tree edits can overwrite another agent's work. BM25 may miss relevant work. Scale to hundreds of agents is unproven. JEV has mocked tests, not a live-service test.

The build pins Rolldown 1.2.15: 1.2.18's native Linux binding crashes with SIGILL on the test host before Vite loads its config. TypeBox 1.4.7 shipped without declarations, and lucide-react 1.84.0 shipped without its ESM entry point and declarations. Both packages are pinned to the last working releases.

Pi 1.5.2's missing-cwd Continue/Fork choices apply to interactive sessions, not RPC workers. Continue leaves the recorded cwd unchanged; Fork creates a new Pi session ID, not a copy of the swarm database or worker sessions. Swarm recovery reuses explicit worker session files in the same project; moving a project whose recorded cwd no longer exists is not repaired automatically. The board reads those files directly and does not depend on Pi's `/import` copies or session-ID discovery. Recovery does not rely on where Pi creates a new, forked or cloned session after opening a file.

RPC ordering and process cleanup affect recovery. Budget reports can lag or be incomplete and exclude Main. The unauthenticated localhost board is not a sandbox. Windows process cleanup is unsupported.

## Tests

Run `npm run typecheck`, `npm test`, `npm run --ignore-scripts test:ui`, `npm run format:check`, `npm run check:size` and `npm run build:ui`. Backend pretests refresh Pi dependencies to latest. Backend and e2e commands set test concurrency before the file glob so Node honors serial execution. Suites cover graph transitions, vote currency, notification triggers, blockers, completion gates, resume updates, interruption restarts and attachment, retirement eligibility, search, skills, SQLite, fake-peer runners, HTTP and UI components. Review fixtures cover owner/status rules, verdict parsing and application, process isolation, session reuse and separation, timeout/process-tree cleanup, startup reset, migration and usage accounting.

`npm run test:evergreen` also runs `npm run test:e2e`. Runtime e2e checks extension loading, SQLite, the board and relaunch; live e2e checks delegation and resume. Use `$EVERGREEN_PI_BIN` or `pi` on PATH. Live tests require `$EVERGREEN_E2E_MODEL`, credentials and network access, spend tokens and retain failed projects under `tmp/`. Pi subprocess tests close stdin explicitly. The live test uses subprocess timeouts rather than a cumulative swarm budget so the initial run cannot exhaust the time available for resume. The live fixture supplies local instructions to keep workers and reviewers inside the test project rather than applying ancestor-repository Git/release rules. Live fixture requirements describe artifacts only; review and voting instructions stay in the task prompt to avoid circular workflow acceptance criteria. The live fixture uses four workers so the two seeded planning tasks and the resume-planning task can have different owners while leaving an independent voter. It does not require a leaderless swarm to obey a single-owner test-only scheduling rule. They do not establish scale or multi-model quality.

## Relevant changelog topics

Watch tool registration and termination, lifecycle settlement and cancellation, CLI flags and trust, RPC framing and ordering, session JSONL, model/pricing reports and TUI render contracts.
