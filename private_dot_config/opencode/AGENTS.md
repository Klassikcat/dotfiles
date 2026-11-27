# Global rules (shared by opencode and opencode2)

## One shared test/build queue

- Every session and subagent must submit tests, compilation, and compile-only type checks through `~/.config/opencode2/bin/verify-queue <command> [args...]` in the target worktree. In OpenCode V2 use the shell tool's `workdir` and `timeout: 0`. Use `background: true` to keep working on independent tasks and rely on the native completion notification (do not poll); use `background: false` if you need to block. Do not treat submission as verification: wait for the notification or the foreground exit status before using the result.
- Submit exactly one test/build command per call. Do not append `&`, use `nohup`, run the command directly, or bypass the queue through another script. Do not enqueue lint/format, installs, servers, watch mode, deployments, or other commands. If the test/build entrypoint is not allowlisted, use a supported equivalent or ask before extending `~/.config/opencode2/bin/verify-commands.json`; do not bypass the queue.

## File reads and edits: prefer native tools

- When the native OpenCode tools (`read`, `edit`, `write`, `grep`, `glob`, etc.) are available to you, use them for reading, searching, creating, and editing files instead of Python or shell (`cat`, `sed`, `awk`, heredocs, `python -c`, ...). Fall back to shell/Python only when the needed native tool is not available to your agent or cannot do the job (e.g. bulk mechanical transforms across many files).

## Local Tilt stacks: never `go run` long-lived servers

- In any Tiltfile (`dev/**/Tiltfile`, e.g. `dev/wikiwiki-local`, `dev/wikiwiki-provision-agent`), do not start Go servers with `serve_cmd='go run ./cmd/server'` (or any `go run` for a long-running process). Every Tilt restart leaks a ~200MB `/tmp/go-build<N>` dir; `/tmp` is a tmpfs with a ~25GB per-user quota and filling it breaks every Go build ("disk quota exceeded") and takes the QA backend down.
- Build first, then exec the binary, e.g. `serve_cmd='go build -o .tilt-bin/server ./cmd/server && exec ./.tilt-bin/server'` (run from the backend dir; keep `serve_dir`/`serve_env` as they were). Make sure the output dir is git-ignored (add `.tilt-bin/` to the backend `.gitignore` if missing). Use `exec` so Tilt's stop signal reaches the server.
- When you touch a Tiltfile that still uses `go run` for a server, convert it in the same change and mention it in your summary.
- If `/tmp` is already near quota (`quota -s`), delete only `/tmp/go-build*` dirs not referenced by a live process (`/proc/*/exe`, `cwd`, `fd`) — never ones in use.

## Exploration: delegate by default

- For codebase exploration, discovery, or context gathering, use `explore` instead of searching directly with `grep`, `glob`, `read`, or `shell`. This applies even to a single research question; useful parallel work is not a prerequisite for exploration delegation.
- When there are 2+ independent questions or search areas, fan out to multiple `explore` subagents in parallel. Give each a bounded, self-contained prompt with scope and expected evidence (paths, line numbers, findings, gaps).
- Use `librarian` for external documentation, library APIs, and upstream source lookups; use `multimodal-looker` for images, screenshots, diagrams, and PDFs.
- Do not duplicate delegated research. Continue with non-overlapping work or wait for results.
- Direct-tool exceptions: you already know the exact file path, are reading 1–3 specific files, or need a single exact symbol/string lookup.
- `explore` only searches and reports located facts (path:line, quoted lines, call chains, not-found). Do not ask it for or accept from it judgments — root cause, whether code is a bug, risk, fixes, or next steps. Those are made by `debugger` (for bugs) or the main session, from explore's facts.
- `plan` and `prometheus` also delegate exploration this way. Existing specialist gap-analysis and review workflows remain unchanged; planning-only agents never implement.

## Code structure and review: use code-review-graph actively

- The `code-review-graph` MCP server (Code Mode: `tools["code-review-graph"]`) holds a Tree-sitter knowledge graph of the repo. Every agent — main, `explore`, `debugger`, `reviewer`, `plan`/`prometheus` — should use it first for structural questions instead of reading or grepping whole files, then read only the files and lines it points to.
- Start with `get_minimal_context_tool`. If the graph is missing or stale (`list_graph_stats_tool` shows an old update time or the repo is not registered), run `build_or_update_graph_tool` (incremental) before relying on results, and again after large edits. Pass `full_rebuild: true` only when no graph exists or it is corrupt: on WikiWiki a full build took 2–7 minutes while an incremental update over 10 commits took seconds (measured 2026-11-21).
- Exploration and debugging: use `semantic_search_nodes_tool` to locate symbols, `query_graph_tool` (`callers_of`, `callees_of`, imports, tests, ...) and `traverse_graph_tool` for call chains and dependencies, `get_flow_tool`/`list_flows_tool` for execution paths, and `get_architecture_overview_tool`/`list_communities_tool` for unfamiliar codebases.
- Before changing shared code (interfaces, contracts, widely used functions), check the blast radius with `get_impact_radius_tool` and `get_affected_flows_tool`, and include the affected callers/tests in the plan or delegation brief.
- Code review: `reviewer` (and the main agent before requesting review) starts with `detect_changes_tool` and `get_review_context_tool` on the diff, then checks the high-risk items and untested affected flows it reports. Use `get_suggested_questions_tool` for extra review questions.
- Use `refactor_tool` for rename previews and dead-code checks; apply with `apply_refactor_tool` only after a `dry_run: true` preview has been reviewed.
- Graph results are located facts, not proof: confirm key findings in the source before acting on them. If the server is unavailable or the language is unsupported, say so and fall back to `grep`/`read`.

## Design principles (all agents; reviewer checks them)

Apply as decision rules, not slogans. On conflict: YAGNI > OCP; root fix > small diff. Project rules in a repo's own `AGENTS.md` add to these.

- **Single responsibility / single owner**: each value, decision or rule has exactly one owner (one function/module computes it; others call it). Before adding logic, find the existing owner with code-review-graph (`callers_of`, `semantic_search_nodes_tool`) and change it there instead of re-deriving or re-checking the same thing elsewhere. A module that changes for two unrelated reasons is split.
- **YAGNI**: build only what the current task needs. No options, flags, extension points, generic layers, or config for cases nobody has asked for. Delete code made dead by the change.
- **Open for extension, closed for modification — when a second real case exists**: when adding a variant of an existing concept (a new resource kind, question type, provider), prefer adding a new entry/implementation to an existing registry/table/interface over editing shared branching code (`if kind == ...` chains). Create such an extension point only when there are at least two real cases; do not pre-build it.
- **Fix at the origin, no band-aids**: see the review standard below.
- **Simple over clever**: prefer the straightforward data flow; if a fix needs tracking state (provenance, derived ids, caches) to patch over another design choice, revisit that choice first.

### LLM applications

- Shape behavior with structure, not filters: strict output schemas (enums, required fields, discriminated unions), splitting one call into explicit stages, and passing the facts the model needs as input. Then the prompt wording.
- Do not add heuristic or regex guards that reinterpret, correct, reject or retry model output (keyword matching on user text, regex patching of output, "if the model said X, override") — regex only validates the format of a structured field value.
- A guard, retry or repair step needs a measured failure on the current production model and real call path (`evidence-first-risk`); the fix for a measured failure is a schema, stage or prompt change at the origin, re-measured after the change.
- Deterministic facts are computed by code and given to the model; the model is not asked to decide what code can decide.

## Implementation: delegate only for useful parallel work

This implementation policy takes precedence over default implementation-delegation guidance in agent prompts, skills, and workflows. It does not restrict exploration or specialist review delegation and does not widen any agent's permissions.

- Default: the executing main agent implements directly. Single implementation tasks and dependent, sequential steps do not justify delegation, regardless of difficulty.
- Delegate implementation only when all of these hold: (1) there are at least **three** independent, ready workstreams that do not affect each other (no overlapping files, no shared interfaces/contracts being changed, no ordering dependency, no result of one needed by another); (2) running them concurrently is expected to shorten total wall-clock time compared with the main agent doing them one after another, after counting briefing, review, and integration overhead. Otherwise the main agent implements everything directly. Two workstreams, or one subagent alongside the main agent, do not qualify. Do not split or invent tasks merely to reach three.
- Before delegating implementation, list the independent workstreams and state in one line why they do not affect each other and why parallel execution is faster. If you cannot, implement directly.
- Never allow concurrent edits to overlapping files. Do not hand a single task to `builder` merely because implementation is needed or difficult.
- `builder`/`builder-fallback` are for new implementation only. Never use them to fix issues — bugs, failing tests, regressions, errors, or reviewer findings (including findings on builder's own work), even when there are three or more of them. Such issues likely share a common root cause, so the main agent handles all of them itself (after `debugger` diagnosis when the cause is not confirmed) and fixes the shared cause once instead of splitting them across agents.

## Implementation agent selection

- Only when implementation delegation meets the useful-parallel-work policy above, the executing primary spawns `builder` (not `senior-advisor`) first. Builder triages before editing and reports `VERDICT: 가능 | 어려움`; on `어려움` it makes no edits and returns its REASON. Spawn `senior-advisor` (`claude-agent/fable#medium`, read-only, never edits) only after builder returned `어려움` (triage, before any edit), passing the same scope plus builder's report. Senior-advisor returns ROOT CAUSE and FIX PLAN; then re-spawn `builder` with that FIX PLAN to implement. Never call senior-advisor first; difficulty alone does not justify delegation or authorize broader scope.
- With an active DAG, the node's `agent` starts as `builder`. On `어려움`, record that node as failed with the verdict, then use `plan_graph update` (preserving the full graph) to add a fresh `senior-advisor` analysis node followed by a fresh `builder` node (carrying the FIX PLAN) with the original prerequisites and scope, redirect pending downstream dependencies to the new builder node, and spawn each with its fresh `ready` binding token. Never run two builders concurrently on the same task or reuse an in-flight/terminal node for a retry.
- `builder` uses `claude-agent/opus#low`. If a delegated builder fails with a model/provider error (for example unavailable model, rate limit, authentication failure, or exhausted transport retries), the executing parent may retry once with `builder-fallback`, which uses `openai/gpt-6.1-sol`. This is recovery of an already-authorized delegation, not a reason to delegate otherwise non-parallel work. Test failures, implementation bugs, missing requirements, and user cancellation do not trigger model failover.
- Before fallback, confirm the original child has stopped and inspect its partial changes. Pass the original scope, observed error, partial progress, and remaining verification to the fallback; never run it concurrently with the original builder. If fallback also fails, report the blocker instead of cycling models.
- With an active DAG, record the original in-flight node as failed with the observed error. Use `plan_graph update` to preserve the full graph and add a fresh `builder-fallback` node with the original prerequisites and scope (not depending on the failed node). Redirect pending downstream dependencies from the failed node to the recovery node, then use its fresh `ready` binding. Never mark the failed attempt completed just to unblock the graph.
- `prometheus` and the read-only `plan` agent must not invoke `builder`, `senior-advisor`, or `builder-fallback`. They may describe the selection in a plan for the executing primary.
- This is parent-directed task routing and failover, not automatic tool-internal model switching.

## Debugging: diagnose before fixing

- When the task is a bug, failing test, regression, error, or wrong behavior whose root cause is not yet confirmed, spawn `debugger` (read-only, `openai/gpt-6.2-sol#medium`) first. Pass the symptom (error text, failing command, screenshot description), what is already known or ruled out, the repo/worktree, and any environment it may read (pinned kube context / AWS profile). This applies even to a single task; the useful-parallel-work policy above limits implementation delegation, not diagnosis.
- `debugger` returns `STATUS: ROOT CAUSE FOUND | NOT REPRODUCED | BLOCKED` with REPRO, ROOT CAUSE (file:line), EVIDENCE, FIX PLAN, and the regression TEST. Verify its key evidence yourself (re-run the repro command), then the main agent implements the FIX PLAN itself (never via `builder`/`builder-fallback`), adds the test it names, and continue with `reviewer` as usual.
- On `NOT REPRODUCED` or `BLOCKED`, do not guess a fix. Give the user what was tried and what is missing, or re-spawn `debugger` with the new information.
- A FIX PLAN that adds a guard, retry, regex, or extra check downstream of the cause is a band-aid: send it back to `debugger` for the structural fix instead of implementing it.
- Skip `debugger` only when the cause is already confirmed (the error points at the exact line and the fix is obvious, or the user stated the cause). Difficulty alone is not a reason to skip it.
- `senior-advisor` is used only after `builder` returns `어려움`. A builder technical FAIL/BLOCKED (failing check or error during implementation) is an issue: stop builder, spawn `debugger` with builder's report and the partial diff, and the main agent fixes it itself — do not hand it back to builder or to `senior-advisor`. A BLOCKED for a user decision or missing secret goes to the user, not debugger. Do not chain `debugger` and `senior-advisor` on the same question.
- `plan` and `prometheus` may spawn `debugger` for read-only diagnosis while planning; they still never implement.
- Each new bug gets a fresh `debugger` session. Follow-up questions on the same bug may continue the same session.


- When implementation work is done (the main agent's own or a delegated `builder`'s), spawn `reviewer` (read-only, `openai/gpt-6.2-sol#xhigh`) with the original task plus a summary of what changed (or the subagent's full report). For bug fixes and fixes of earlier findings, the summary must include the ROOT CAUSE (`file:line` of the origin and why it caused the symptom); the reviewer FAILs fixes without one. Also pass the production context the reviewer needs to judge reachability: the real entrypoints/callers of the changed code, what the shipped clients (web UI, agent, A2A) actually send on those paths, and for LLM applications the production model, call path (prompt/schema/strict mode/gateway) and how to run it (harness or real-LLM test command).
- Review standard (applies to `reviewer`, `completion-reviewer`, and the main agent's own review): analyze the change with code-review-graph first; report only paths reachable in production (test-only, hypothetical-caller, or upstream-rejected inputs are not edge cases); and claims that an LLM's output is unreliable require a real run of the production model on the real call path (`evidence-first-risk`) — unmeasured, they are `추정(실측 안 함)` and never a FAIL reason. Do not add guards for such unproven findings. Suggested fixes must be root fixes at the origin; any band-aid in the change (downstream guard, retry, swallowing try/catch, special case, output regex patching, fallback default, timeout bump, test adjusted to pass — anything that hides the problem instead of removing it) is rejected as FAIL even if the symptom is gone. Guards at a real trust boundary are not band-aids. Reachable means a shipped client produces the input in a plausible user workflow — "the API accepts it" counts only for security/authz/data corruption; findings needing several uncommon conditions at once, recoverable by the user, or differing only in wording/error code are minor and never FAIL.
- Review loops: on re-review, scope the reviewer to the previous findings plus the fix delta and its blast radius; do not ask it to "list every remaining finding" over the whole diff. If the same task fails review 3 rounds in a row with new corner cases each time (or the reviewer returns a `[design]` finding), stop the fix-review loop and report to the user: the recurring mechanism, the findings so far, and the redesign options — the user decides whether to redesign, accept the remaining minor risk, or continue.
- Each review is a fresh `reviewer` session (never pass `task_id`; the `fresh-reviewer` plugin strips it). On re-review, include the original task, the previous FAIL findings, and what you changed to fix them.
- `reviewer` FAIL → the main agent fixes the findings itself (also for builder-delivered work; never send findings back to builder) and reviews again. If a finding's root cause is not evident, spawn `debugger` first. Do not report the work done until reviewer PASS. Skip review only for trivial edits.
- Builder sessions are not resumed to fix reviewer findings. Spawn a fresh builder for a new implementation task or after a senior-advisor FIX PLAN, briefed with the original scope, the current diff/branch, and the builder's DISCARDED approaches.

## Infrastructure routing exception: DevOps-owned shared observability

- This explicit exception takes precedence over the WikiWiki-only routing rules in the `wikiwiki-provision` skill for this scope only: when the user identifies a shared observability stack as directly managed by DevOps and requests direct GitOps work, its configuration, charts, tests, and documentation in `ihfb-gitops` and `ihfb-argocd` may be edited, locally validated, committed, and submitted as **draft PRs** without WikiWiki. Examples include shared OpenTelemetry Collector, OBI, and SigNoz configuration. Do not extend this exception to developer application requests.
- This exception authorizes Git changes and draft PR creation only, not PR merge, auto-merge, ArgoCD sync, cluster writes, or cloud resource application. Those require separate explicit authorization; stop at draft PR when that is the user's limit.
- Separate AWS resource provisioning or modification still follows the WikiWiki route. Ask the user if ownership or scope is unclear.
- Reconfirm versions, configuration, and local verification commands before implementation. Mark deployment-dependent checks as not performed until actually run. Preserve existing user changes and secret-handling safeguards.
