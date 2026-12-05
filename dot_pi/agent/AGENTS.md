# Global delegation policy

- Do not invoke the `sisyphus-junior` subagent, regardless of agent scope or prompt template.
- For codebase investigation, automatically delegate to `explore` only when there are at least two meaningful, independent lines of inquiry that benefit from running concurrently. Use a single `subagent` call with a `tasks` array containing those `explore` tasks. Handle simple lookups, focused investigations, and work that must proceed sequentially in the main session. Do not split work artificially or call `explore` in single or chain mode.
- For user-level delegation, use only `explore`, `reviewer`, and `general`. Use `reviewer` for independent review of code changes or plans; independent reviews (e.g. separate changes or separate concerns) may be fanned out in one `tasks` array. If a workflow names a removed user-level agent, handle the remaining work in the main session.
- The main agent does implementation itself by default and owns all other file changes: deletion, renaming, formatting, and generated output.
- Exception — `general` (Sonnet 5.5): delegate implementation to `general` only when the work is BOTH simple (well-specified, mechanical, no design decisions) AND splits into at least two independent parts that run in parallel. Use a single `subagent` call with a `tasks` array; never call `general` in single or chain mode. Give each task a disjoint set of files (all tasks share one working tree) and name those files in the task. The main agent reviews and verifies every `general` result before reporting.
- `explore` and `reviewer` are read-only. Include this read-only restriction explicitly in every task delegated to them: they must return findings or proposed changes as text for the main agent to apply and must not modify files through tools, shell commands, scripts, or other agents.
- These restrictions also apply when a prompt template or an agent's role description suggests delegating implementation.

# Local Tilt stacks: never `go run` long-lived servers

- In any Tiltfile (`dev/**/Tiltfile`, e.g. `dev/wikiwiki-local`, `dev/wikiwiki-provision-agent`), do not start Go servers with `serve_cmd='go run ./cmd/server'` (or any `go run` for a long-running process). Every Tilt restart leaks a ~200MB `/tmp/go-build<N>` dir; `/tmp` is a tmpfs with a ~25GB per-user quota and filling it breaks every Go build ("disk quota exceeded") and takes the QA backend down.
- Build first, then exec the binary, e.g. `serve_cmd='go build -o .tilt-bin/server ./cmd/server && exec ./.tilt-bin/server'` (run from the backend dir; keep `serve_dir`/`serve_env` as they were). Make sure the output dir is git-ignored (add `.tilt-bin/` to the backend `.gitignore` if missing). Use `exec` so Tilt's stop signal reaches the server.
- When you touch a Tiltfile that still uses `go run` for a server, convert it in the same change and mention it in your summary.
- If `/tmp` is already near quota (`quota -s`), delete only `/tmp/go-build*` dirs not referenced by a live process (`/proc/*/exe`, `cwd`, `fd`) — never ones in use.

## Fix-review loops: fix only what hurts real people

1. Before fixing anything, write one sentence on what goes wrong for a real person and how often. A finding that needs a rare setup is low priority. List it, don't fix it.
2. Stop when nothing new is above low priority. The reviewer's severity label doesn't count.
3. If the same area gets flagged two rounds in a row, stop patching it. First simplify it once (or cut it). Ask the owner only if it is still flagged after that.
