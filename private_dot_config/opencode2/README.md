# OpenCode V2 profile

`opencode2` uses the launcher in `bin/opencode2`, which sets
`OPENCODE_CONFIG_DIR=$HOME/.config/opencode2` for V2 only.
The upstream executable stays at `~/.opencode/bin/opencode2` for upgrades.
The sibling `bin/opencode` launcher explicitly selects the original V1
directory, including when invoked from a shell that inherited V2's environment.

`~/.config/opencode/cli.json` is a symlink to this profile's `cli.json`.
That filename belongs to V2, despite the legacy directory name; V1 uses
`tui.json`. The symlink ensures a direct invocation of the upstream V2
binary also reads the V2 terminal plugin list. The old CLI file is backed
up as `cli-before-profile-link.json.backup`.

## Plugin locations

| | V1 (`opencode`) | V2 (`opencode2`) |
| --- | --- | --- |
| Global config | `~/.config/opencode/opencode.json` | `~/.config/opencode2/opencode.json` |
| Local server plugins | `~/.config/opencode/plugins/` | `~/.config/opencode2/plugins/` |
| Package plugin list | `plugin` in V1 config | `plugins` in V2 config |
| Terminal plugin list | Existing V1 configuration | `~/.config/opencode2/cli.json` |

V2 includes the context-collection plugin (`explore`, `librarian`,
`multimodal-looker`) plus the native WakaTime integration.
Add future V2 plugins to this profile.

## Shared test/build queue

All local sessions and worktrees share one FIFO. Submit one command in the
worktree where it should run. The foreground call waits for its turn and then
for the process to exit, forwarding its output and returning its exit code.
Set `~/.config/opencode2/verify-concurrency.json` to a single positive JSON
integer (`1` by default; e.g. `2` for two jobs). FIFO applies to starting jobs,
not finishing them. The queue reads the limit before starting each job; lowering
it does not interrupt jobs already running. Invalid values block new starts.
Each running job is pinned to its own block of 8 vCPUs (CPU affinity, inherited
by child processes; `CPUS_PER_COMMAND` in `bin/verify-queue`), so node's test
runner and Go size their workers to 8 instead of every core. Two jobs take
disjoint blocks (vCPUs 0-7 and 8-15 on a 32-vCPU machine).

```bash
~/.config/opencode2/bin/verify-queue go test ./...
~/.config/opencode2/bin/verify-queue pnpm run build
```

In V2 set the shell tool's `workdir` and use `background: true` to let the
session continue while the job waits and runs. OpenCode sends the output and
exit status to the submitting session in its native completion notification.
Wait for that notification before relying on the result; do not poll. Use
`background: false` if you want to block, and never append `&`. The V2
`verify-queue` plugin sets `timeout: 0` for recognized submissions in either mode
and rejects common direct test/build invocations.
V1 shares the `AGENTS.md` rule and the same runner, but not the V2 guard.
The guard is not a shell sandbox: aliases, nested scripts, and unrecognized
shell syntax still rely on the shared rule.

`bin/verify-commands.json` lists the accepted entrypoints. Only use test/build
scripts that terminate; no lint, formatting, installs, deploys, servers, or
watch mode. For repo-specific entrypoints, confirm what they run before adding
an explicit prefix. The runner executes one argv array, not a shell string.
State lives in `~/.local/state/opencode2/verify-queue/`; there is no daemon.
Do not delete that directory while jobs may be queued or running.

Verify the queue and guard with:

```bash
~/.config/opencode2/bin/verify-queue node --test ~/.config/opencode2/tests/verify-queue.test.mjs
```

## WakaTime (native V2 port)

Validated on `opencode2 0.0.0-beta-19289`. This is a default-export
`{ id, setup(ctx) }` plugin, not V1 hook objects. Local files auto-load;
no package-list entry or V1 config change is required.

- `plugins/wakatime-v2.js`: observes successful native `tool.hook("execute.after")`
  calls for read/write/edit/patch, including nested calls. Resolves relative
  paths against the V2 working directory, uses native file diffs for line
  counts, skips directories/failed tools, deduplicates call IDs, and batches
  pending file activity at 60-second intervals with an initial 1-second delay.
  Idle/deletion/disposal also flush pending activity. No prompt, file contents,
  shell command text or API key is included in heartbeat arguments.
  The editor identifier is `opencode2-cli/<version>`, category **ai coding**.
  Idle chat without file-tool activity is not tracked.

WakaTime reuses `~/.wakatime/wakatime-cli` and `~/.wakatime.cfg`; existing
privacy/exclusion settings and the CLI's offline queue remain in effect.
`WAKATIME_HOME` and `WAKATIME_CLI_PATH` are supported. The CLI is not downloaded
at startup; if missing, coding continues and `~/.wakatime/opencode2.log` records
an error. CLI failures are non-fatal; pending batches handed to a missing or
killed CLI are not retained by the plugin. Normal network retries/offline
storage are handled by the installed CLI. Detailed CLI logs: `~/.wakatime/wakatime.log`.

Verification:

```bash
node --test ~/.config/opencode2/tests/integrations.test.mjs
opencode2 plugin list
opencode2 api GET /api/plugin  # WakaTime should have state.status = active
```

Checked: unit tests, real V2 plugin registration and a real WakaTime CLI heartbeat (exit 0).
The unit tests mock model callbacks and CLI transport; no paid model generation
was used for verification. Node syntax checks and the final changed-file LSP
diagnostics sweep passed; this is a standalone JS profile, not a typed SDK project.

The running service hot-loads these files. If an existing TUI does not refresh
its slash-command list, reopen it. To disable the port, move its `.js` file outside
`plugins/`; there is no V1 configuration to roll back. Review compatibility
after future V2 beta upgrades.

Model/provider and MCP settings were copied from V1 when this profile was
created. Subsequent edits to either config are independent. The `agent`,
`agents`, and `commands` directories link to the existing definitions to
preserve the user's custom agents and commands.

This separates global plugin discovery. Project-local `opencode.json(c)`
and `.opencode/plugins/` still follow each version's normal discovery rules.
In particular, launching inside the V1 config folder can load its
`opencode.json` as a project config.

## Activate

Open a new terminal (Bash and Nushell launchers are configured). Exit old
OpenCode V2 TUI processes first: an already-running client can recreate the
server with the profile captured when that client started.

In Bash:

```bash
source ~/.bashrc
opencode2 service restart
```

In Nushell, open a new terminal and run:

```nu
opencode2 service restart
opencode2 --continue
```

The V2 service also needs its own persisted environment; the launcher's
environment alone does not configure an already-running service. Both
`~/.config/opencode/service.json` and this profile's `service.json` store
`env.OPENCODE_CONFIG_DIR` pointing at this V2 profile. These are V2 service
settings, not V1 plugin settings. They are managed through
`opencode2 service set env OPENCODE_CONFIG_DIR "$HOME/.config/opencode2"`.

The launcher selects V2's CLI settings too. Direct invocations use the
default `cli.json` symlink above, so both entrypoints share the same V2
terminal plugin list.
