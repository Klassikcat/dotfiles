/**
 * Syntax-highlighted diffs for the built-in edit tool.
 *
 * Keeps the built-in edit tool (execution, streaming preview, header colors) and only replaces the
 * diff body text: added lines are syntax highlighted behind a green gutter, removed lines stay red,
 * and for one-line modifications the changed span is shown inverted.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createEditToolDefinition, getLanguageFromPath, highlightCode } from "@earendil-works/pi-coding-agent";

type Theme = { fg(color: string, text: string): string };
type Line = { prefix: "+" | "-" | " "; num: string; content: string } | { raw: string };

const ANSI = /\x1b\[[0-9;]*m/y;
const INV_ON = "\x1b[7m";
const INV_OFF = "\x1b[27m";

function parse(line: string): Line {
	const m = line.match(/^([+\- ])(\s*\d*)\s(.*)$/);
	return m ? { prefix: m[1] as "+" | "-" | " ", num: m[2], content: m[3].replace(/\t/g, "   ") } : { raw: line };
}

/** Changed span [start, end) of `a` against `b` by common prefix/suffix. */
export function changedSpan(a: string, b: string): [number, number] {
	let p = 0;
	while (p < a.length && p < b.length && a[p] === b[p]) p++;
	let s = 0;
	while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
	return [p, a.length - s];
}

/** Wraps visible characters [start, end) of an ANSI string in inverse video. */
export function invertRange(text: string, start: number, end: number): string {
	if (start >= end) return text;
	let out = "";
	let visible = 0;
	let i = 0;
	while (i < text.length) {
		ANSI.lastIndex = i;
		const esc = ANSI.exec(text);
		if (esc) {
			out += esc[0];
			i += esc[0].length;
			continue;
		}
		if (visible === start) out += INV_ON;
		out += text[i++];
		if (++visible === end) out += INV_OFF;
	}
	return visible < end ? out + INV_OFF : out;
}

export function renderHighlightedDiff(diff: string, lang: string | undefined, theme: Theme): string {
	const lines = diff.split("\n").map(parse);

	// Highlight the new side (context + added) per contiguous hunk so multi-line tokens keep their state.
	const highlighted = new Map<number, string>();
	let hunk: number[] = [];
	const flush = () => {
		if (!hunk.length) return;
		const code = hunk.map((i) => (lines[i] as { content: string }).content).join("\n");
		const out = highlightCode(code, lang);
		hunk.forEach((i, k) => highlighted.set(i, out[k] ?? ""));
		hunk = [];
	};
	lines.forEach((l, i) => ("raw" in l ? flush() : l.prefix !== "-" && hunk.push(i)));
	flush();

	const out: string[] = [];
	for (let i = 0; i < lines.length; i++) {
		const l = lines[i];
		if ("raw" in l) {
			out.push(theme.fg("toolDiffContext", l.raw));
		} else if (l.prefix === " ") {
			out.push(theme.fg("toolDiffContext", ` ${l.num} ${l.content}`));
		} else if (l.prefix === "+") {
			out.push(theme.fg("toolDiffAdded", `+${l.num} `) + highlighted.get(i));
		} else {
			// Collect the removed block and the added block that follows it.
			let j = i;
			while (j < lines.length && (lines[j] as Line & { prefix?: string }).prefix === "-") j++;
			let k = j;
			while (k < lines.length && (lines[k] as Line & { prefix?: string }).prefix === "+") k++;
			const removed = lines.slice(i, j) as { num: string; content: string }[];
			const oneToOne = removed.length === 1 && k - j === 1;
			for (const r of removed) {
				let content = r.content;
				if (oneToOne) {
					const [s, e] = changedSpan(content, (lines[j] as { content: string }).content);
					content = invertRange(content, s, e);
				}
				out.push(theme.fg("toolDiffRemoved", `-${r.num} ${content}`));
			}
			for (let a = j; a < k; a++) {
				const added = lines[a] as { num: string; content: string };
				let body = highlighted.get(a) ?? "";
				if (oneToOne) {
					const [s, e] = changedSpan(added.content, removed[0].content);
					body = invertRange(body, s, e);
				}
				out.push(theme.fg("toolDiffAdded", `+${added.num} `) + body);
			}
			i = k - 1;
		}
	}
	return out.join("\n");
}

export default function (pi: ExtensionAPI) {
	const original = createEditToolDefinition(process.cwd());
	// shortcut: unbounded growth is capped by clearing; fine for a session's worth of edits.
	const cache = new Map<string, string>();

	const render = (diff: string, path: string | undefined, theme: Theme) => {
		const lang = path ? getLanguageFromPath(path) : undefined;
		const key = `${theme.fg("toolDiffAdded", "")}\0${lang}\0${diff}`;
		let text = cache.get(key);
		if (text === undefined) {
			if (cache.size > 500) cache.clear();
			text = renderHighlightedDiff(diff, lang, theme);
			cache.set(key, text);
		}
		return text;
	};

	// The built-in call component is a Box: [header Text, Spacer, diff Text] with the diff in `preview`.
	const patch = (component: any, args: any, theme: Theme) => {
		const diff = component?.preview?.diff;
		const body = component?.children?.at(-1);
		if (typeof diff !== "string" || component.children.length < 3 || typeof body?.setText !== "function") return;
		body.setText(render(diff, args?.path ?? args?.file_path, theme));
	};

	pi.registerTool({
		...original,
		renderCall(args, theme, context) {
			const component = original.renderCall!(args, theme, context);
			patch(component, args, theme);
			return component;
		},
		renderResult(result, options, theme, context) {
			const component = original.renderResult!(result, options, theme, context);
			patch((context.state as any).callComponent, context.args, theme);
			return component;
		},
	});
}
