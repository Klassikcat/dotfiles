/**
 * neovim/lualine-style statusline footer.
 */
import { execFile } from "node:child_process";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth, type TUI } from "@earendil-works/pi-tui";

const fmt = (n: number) => (n < 1000 ? `${n}` : n < 1e6 ? `${(n / 1000).toFixed(1)}k` : `${(n / 1e6).toFixed(1)}M`);
const elapsed = (ms: number) => {
	const s = Math.floor(ms / 1000);
	return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m${s % 60}s` : `${Math.floor(s / 3600)}h${Math.floor(s / 60) % 60}m`;
};

export default function (pi: ExtensionAPI) {
	let startedAt: number | undefined; // set while the agent is working
	let ticker: ReturnType<typeof setInterval> | undefined;
	let aheadBehind = ""; // e.g. "⇡2 ⇣1" vs upstream
	let activeTui: TUI | undefined;

	const stopTicker = () => { if (ticker) clearInterval(ticker); ticker = undefined; };

	// Not pi.exec: its first call at startup came back with empty stdout (observed in pi 1.6.1).
	const refreshAheadBehind = (cwd: string) =>
		execFile("git", ["rev-list", "--left-right", "--count", "@{upstream}...HEAD"], { cwd }, (err, out) => {
			const [behind, ahead] = err ? [] : out.trim().split(/\s+/).map(Number);
			aheadBehind = [ahead ? `⇡${ahead}` : "", behind ? `⇣${behind}` : ""].filter(Boolean).join(" ");
			activeTui?.requestRender();
		});

	// Only the interactive TUI session; other in-process sessions must not touch this footer's state.
	pi.on("agent_start", (_e, ctx) => {
		if (ctx.mode !== "tui") return;
		startedAt = Date.now();
		stopTicker();
		ticker = setInterval(() => activeTui?.requestRender(), 1000);
		activeTui?.requestRender();
	});
	pi.on("agent_settled", (_e, ctx) => {
		if (ctx.mode !== "tui") return;
		startedAt = undefined;
		stopTicker();
		refreshAheadBehind(ctx.cwd);
	});
	pi.on("tool_execution_end", (_e, ctx) => { if (ctx.mode === "tui") refreshAheadBehind(ctx.cwd); });
	// After session replacement this instance's ctx throws on use; a late footer render must not touch it.
	let alive = true;
	pi.on("session_shutdown", () => { alive = false; stopTicker(); activeTui = undefined; });

	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		const cwd0 = ctx.cwd;
		refreshAheadBehind(cwd0);

		ctx.ui.setFooter((tui, theme, footerData) => {
			activeTui = tui;
			const unsub = footerData.onBranchChange(() => refreshAheadBehind(cwd0));
			const block = (color: Parameters<typeof theme.fg>[0], text: string) =>
				theme.fg(color, theme.bold(`\x1b[7m ${text} \x1b[27m`));
			const sep = theme.fg("dim", " │ ");

			return {
				dispose: unsub,
				invalidate() {},
				render(width: number): string[] {
					if (!alive) return [];
					let input = 0, output = 0, cost = 0;
					for (const e of ctx.sessionManager.getBranch()) {
						if (e.type === "message" && e.message.role === "assistant") {
							const u = (e.message as AssistantMessage).usage;
							input += u.input; output += u.output; cost += u.cost.total;
						}
					}
					const home = process.env.HOME ?? "";
					const cwd = home && ctx.cwd.startsWith(home) ? `~${ctx.cwd.slice(home.length)}` : ctx.cwd;
					const branch = footerData.getGitBranch();
					const name = ctx.sessionManager.getSessionName();

					const pct = ctx.getContextUsage()?.percent;
					const pctColor = pct == null ? "dim" : pct > 90 ? "error" : pct > 70 ? "warning" : "muted";
					const ctxStr = theme.fg(pctColor, `ctx ${pct == null ? "?" : Math.round(pct)}%`);

					const m = ctx.model;
					const thinking = m?.reasoning ? ` • ${pi.getThinkingLevel()}` : "";

					const left =
						(startedAt !== undefined
							? block("warning", `WORKING ${elapsed(Date.now() - startedAt)}`)
							: block("success", "IDLE")) +
						(branch ? " " + theme.fg("accent", ` ${branch}`) : "") +
						(branch && aheadBehind ? " " + theme.fg("warning", aheadBehind) : "") +
						sep + theme.fg("muted", cwd) +
						(name ? sep + theme.fg("muted", name) : "");
					const right =
						theme.fg("dim", `↑${fmt(input)} ↓${fmt(output)} $${cost.toFixed(2)}`) + sep +
						ctxStr + sep +
						block("accent", `${m?.id ?? "no-model"}${thinking}`);

					const gap = width - visibleWidth(left) - visibleWidth(right);
					const lines = [gap >= 1 ? left + " ".repeat(gap) + right : truncateToWidth(left, width, "")];

					// Keep other extensions' setStatus() output (lsp, wakatime, ...).
					const statuses = [...footerData.getExtensionStatuses().entries()]
						.sort(([a], [b]) => a.localeCompare(b))
						.map(([, t]) => t.replace(/\s+/g, " ").trim());
					if (statuses.length) lines.push(truncateToWidth(statuses.join(sep), width, theme.fg("dim", "…")));
					return lines;
				},
			};
		});
	});
}
