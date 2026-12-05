/**
 * gitsigns-style one-line summary above the editor:
 *   ± unstaged 2 files +3 -1 │ ⎇ origin/main 5 files +42 -7
 * unstaged: working tree vs index, plus untracked files.
 * origin/main: working tree vs merge-base with the main branch (= what a PR would contain, incl. uncommitted).
 * Refreshes on session start, after each tool call, and when the agent settles.
 */
import { execFile } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "@earendil-works/pi-tui";

type Summary = { label: string; icon: string; files: number; add: number; del: number };

export default function (pi: ExtensionAPI) {
	let sections: Summary[] = [];
	let running = false;
	let again = false;
	// After session replacement this instance's ctx throws on use; async git results must not touch it.
	let alive = true;
	pi.on("session_shutdown", () => { alive = false; });

	// Not pi.exec: its first call at startup came back with empty stdout (observed in pi 1.6.1).
	const git = (cwd: string, args: string[]) =>
		new Promise<string | undefined>((resolve) =>
			execFile("git", args, { cwd, maxBuffer: 16 << 20 }, (err, stdout) => resolve(err ? undefined : stdout)),
		);

	// Untracked files count as all-added lines. shortcut: skips files >1MB and binaries, fine for a status line.
	async function untrackedLines(cwd: string, files: string[]): Promise<number> {
		const counts = await Promise.all(files.map(async (f) => {
			const p = join(cwd, f);
			const s = await stat(p).catch(() => undefined);
			if (!s?.isFile() || s.size > 1 << 20) return 0;
			const buf = await readFile(p);
			if (buf.includes(0)) return 0;
			const n = buf.toString().split("\n").length;
			return buf.length && buf[buf.length - 1] !== 10 ? n : n - 1;
		}));
		return counts.reduce((a, b) => a + b, 0);
	}

	async function summarize(cwd: string, args: string[], untracked: string[], newLines: number) {
		const nums = (await git(cwd, ["diff", "--no-renames", "--numstat", ...args])) ?? "";
		let files = untracked.length, add = newLines, del = 0;
		for (const l of nums.split("\n")) {
			const [a, d, ...p] = l.split("\t");
			if (!p.length) continue;
			files++;
			add += Number(a) || 0; // "-" for binaries
			del += Number(d) || 0;
		}
		return { files, add, del };
	}

	async function mainBase(cwd: string): Promise<string | undefined> {
		const head = (await git(cwd, ["rev-parse", "--abbrev-ref", "origin/HEAD"]))?.trim();
		for (const ref of [head, "origin/main", "origin/master", "main", "master"]) {
			if (ref && ref !== "origin/HEAD" && (await git(cwd, ["rev-parse", "--verify", "-q", ref])) !== undefined) return ref;
		}
	}

	async function refresh(ctx: ExtensionContext) {
		if (running) { again = true; return; } // coalesce bursts of tool calls
		running = true;
		try {
			const cwd = ctx.cwd;
			const others = await git(cwd, ["ls-files", "--others", "--exclude-standard"]);
			if (others === undefined) { sections = []; return; } // not a git repo
			const untracked = others.split("\n").filter(Boolean);
			const newLines = await untrackedLines(cwd, untracked);

			const next: Summary[] = [{ label: "unstaged", icon: "±", ...(await summarize(cwd, [], untracked, newLines)) }];
			const base = await mainBase(cwd);
			const mb = base && (await git(cwd, ["merge-base", base, "HEAD"]))?.trim();
			if (base && mb) next.push({ label: base, icon: "⎇", ...(await summarize(cwd, [mb], untracked, newLines)) });
			sections = next.filter((s) => s.files);
		} finally {
			running = false;
			if (!alive) return;
			render(ctx);
			if (again) { again = false; void refresh(ctx); }
		}
	}

	function render(ctx: ExtensionContext) {
		if (!sections.length) return ctx.ui.setWidget("git-changes", undefined);
		const shown = sections;
		ctx.ui.setWidget("git-changes", (_tui, theme) => ({
			invalidate() {},
			render(width: number): string[] {
				const parts = shown.map((s) =>
					theme.fg("dim", `${s.icon} `) + theme.fg("muted", s.label) +
					theme.fg("dim", ` ${s.files} file${s.files > 1 ? "s" : ""} `) +
					theme.fg("success", `+${s.add}`) + " " + theme.fg("error", `-${s.del}`),
				);
				return [truncateToWidth(parts.join(theme.fg("dim", " │ ")), width, theme.fg("dim", " …"))];
			},
		}));
	}

	// Only the interactive TUI session; other in-process sessions (e.g. cwd ~) would clear the widget.
	const onTui = (_e: unknown, ctx: ExtensionContext) => { if (ctx.mode === "tui") void refresh(ctx); };
	pi.on("session_start", onTui);
	pi.on("tool_execution_end", onTui);
	pi.on("agent_settled", onTui);
}
