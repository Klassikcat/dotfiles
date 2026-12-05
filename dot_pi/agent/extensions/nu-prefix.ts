/**
 * nu-prefix: run Nushell from the prompt.
 *   > <code>   -> !nu -c '<code>'   (output kept in context)
 *   >> <code>  -> !!nu -c '<code>'  (output excluded from context)
 * The editor border turns orange (theme's mdHeading colour) while the input starts with ">".
 *
 * Port of ~/Projects/Personal/opencode-hooks/hooks-pi/nu-prefix (OMP). pi handles "!" in the editor's
 * submit path *before* the `input` event, so the rewrite happens on the submit key instead, then pi's
 * own bash path runs it (streaming, abort, history).
 */
import { CustomEditor, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** Pure rewrite, exported for the self-check below. Returns undefined when not a nu command. */
export function rewrite(text: string): string | undefined {
	const t = text.trimStart();
	if (!t.startsWith(">")) return;
	const excluded = t.startsWith(">>");
	const code = t.slice(excluded ? 2 : 1).trim();
	if (!code) return; // bare ">" / ">>": leave as is
	return `${excluded ? "!!" : "!"}nu -c '${code.replace(/'/g, "'\\''")}'`;
}

export default function (pi: ExtensionAPI) {
	let alive = true;
	pi.on("session_shutdown", () => { alive = false; });

	pi.on("session_start", (_e, ctx) => {
		if (ctx.mode !== "tui") return;
		// Defer so another extension's editor (e.g. pending-message-up) is installed first; we wrap it.
		setTimeout(() => {
			if (!alive) return;
			const previous = ctx.ui.getEditorComponent();
			ctx.ui.setEditorComponent((tui, theme, kb) => {
				const ed = previous ? previous(tui, theme, kb) : new CustomEditor(tui, theme, kb);
				const isNu = () => ed.getText().trimStart().startsWith(">");

				// pi reassigns borderColor (thinking level / bash mode); keep its value, override while in nu mode.
				let base = ed.borderColor;
				// mdHeading = the theme's orange in atom-one/catppuccin; stands out from bash-mode green.
				// ctx.ui.theme, not the EditorTheme arg: it follows light/dark switches. Guard: ctx is stale after replacement.
				const nuColor = (s: string) => (alive ? ctx.ui.theme.fg("mdHeading", s) : s);
				Object.defineProperty(ed, "borderColor", {
					configurable: true,
					get: () => (isNu() ? nuColor : base),
					set: (v) => { base = v; },
				});

				const handleInput = ed.handleInput.bind(ed);
				ed.handleInput = (data: string) => {
					if (kb.matches(data, "tui.input.submit") && !("isShowingAutocomplete" in ed && ed.isShowingAutocomplete())) {
						const cmd = rewrite(ed.getText());
						if (cmd) ed.setText(cmd);
					}
					handleInput(data);
				};
				return ed;
			});
		}, 0);
	});
}

