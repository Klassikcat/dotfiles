/**
 * /wt — create a git worktree and move the current pi session into it.
 *
 *   /wt                 the session's model picks branch + base from the conversation (you confirm/edit)
 *   /wt <branch>        new branch from the currently checked-out branch (detached HEAD → HEAD commit)
 *   /wt <branch> <base> new branch from <base>
 *
 * Existing branch: checked out into a new worktree (base ignored). Already checked out in a
 * worktree: the session just moves there.
 * Location: <main-repo>/../<repo>-wt/<branch with / → ->. Same sub-directory is kept.
 * Uncommitted changes in the current tree stay there (confirm prompt).
 *
 * The session is forked with full history (SessionManager.forkFrom, header cwd = worktree) and
 * switched to; the original session stays as its parentSession.
 */

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { type Message, uuidv7 } from "@earendil-works/pi-ai";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ExtensionAPI, ExtensionCommandContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import {
	BorderedLoader,
	convertToLlm,
	CURRENT_SESSION_VERSION,
	serializeConversation,
	SessionManager,
} from "@earendil-works/pi-coding-agent";

const PICK_PROMPT = `You name git branches for a new worktree. Given the conversation so far, the current branch and the list of local branches, choose:
- "branch": a short, new, kebab-case branch name for the work being discussed (use a conventional prefix like feat/, fix/, chore/, refactor/, docs/ when it fits). Must not already exist unless the conversation clearly says to continue that branch.
- "base": the branch to start from. Use the current branch unless the conversation clearly implies another existing branch.
Reply with ONLY a JSON object: {"branch": "...", "base": "..."}`;

const MAX_CONVERSATION_CHARS = 40_000;

function entryToMessage(entry: SessionEntry): AgentMessage | undefined {
	if (entry.type === "message") return entry.message;
	if (entry.type === "compaction") {
		return {
			role: "compactionSummary",
			summary: entry.summary,
			tokensBefore: entry.tokensBefore,
			timestamp: new Date(entry.timestamp).getTime(),
		};
	}
	return undefined;
}

export default function (pi: ExtensionAPI) {
	const git = async (cwd: string, ...args: string[]) => {
		const r = await pi.exec("git", args, { cwd, timeout: 60_000 });
		return { ok: r.code === 0, out: r.stdout.trim(), err: r.stderr.trim() };
	};
	const mustGit = async (cwd: string, ...args: string[]) => {
		const r = await git(cwd, ...args);
		if (!r.ok) throw new Error(`git ${args.join(" ")}: ${r.err || r.out}`);
		return r.out;
	};

	async function pickWithModel(
		ctx: ExtensionCommandContext,
		current: string,
		branches: string[],
	): Promise<string | undefined> {
		if (!ctx.model) {
			ctx.ui.notify("No model selected — give a branch: /wt <branch> [base]", "error");
			return undefined;
		}
		const messages = ctx.sessionManager
			.getBranch()
			.map(entryToMessage)
			.filter((m): m is AgentMessage => m !== undefined);
		let conversation = messages.length ? serializeConversation(convertToLlm(messages)) : "(empty)";
		if (conversation.length > MAX_CONVERSATION_CHARS) conversation = `…${conversation.slice(-MAX_CONVERSATION_CHARS)}`;

		const text = await ctx.ui.custom<string | null>((tui, theme, _kb, done) => {
			const loader = new BorderedLoader(tui, theme, "Choosing a branch name...");
			loader.onAbort = () => done(null);
			const user: Message = {
				role: "user",
				content: [
					{
						type: "text",
						text: `## Conversation\n\n${conversation}\n\n## Current branch\n${current}\n\n## Local branches\n${branches.join("\n")}`,
					},
				],
				timestamp: Date.now(),
			};
			ctx.modelRegistry
				.complete(
					ctx.model!,
					{ systemPrompt: PICK_PROMPT, messages: [user] },
					{ signal: loader.signal, cacheRetention: "none", sessionId: uuidv7() },
				)
				.then((res) =>
					done(
						res.stopReason === "aborted"
							? null
							: res.content
									.filter((c): c is { type: "text"; text: string } => c.type === "text")
									.map((c) => c.text)
									.join(""),
					),
				)
				.catch((err) => {
					ctx.ui.notify(`Branch pick failed: ${err instanceof Error ? err.message : err}`, "error");
					done(null);
				});
			return loader;
		});
		if (text == null) return undefined;

		let branch = "";
		let base = current;
		try {
			const json = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
			branch = String(json.branch ?? "").trim();
			if (json.base) base = String(json.base).trim();
		} catch {
			ctx.ui.notify("Model reply was not JSON — edit it yourself", "warning");
		}
		return ctx.ui.editor("Worktree: <branch> [base]  (save to continue, empty to cancel)", `${branch} ${base}`.trim());
	}

	pi.registerCommand("wt", {
		description: "Create a git worktree and move this session into it: /wt [branch] [base]",
		handler: async (args, ctx) => {
			try {
				await ctx.waitForIdle();
				const cwd = ctx.cwd;
				const top = (await git(cwd, "rev-parse", "--show-toplevel")).out;
				if (!top) {
					ctx.ui.notify("Not inside a git repository", "error");
					return;
				}
				const commonDir = resolve(cwd, await mustGit(cwd, "rev-parse", "--git-common-dir"));
				const mainRoot = basename(commonDir) === ".git" ? dirname(commonDir) : commonDir;
				const subdir = relative(top, cwd);

				const current = (await git(cwd, "symbolic-ref", "--quiet", "--short", "HEAD")).out;
				const headRef = current || (await mustGit(cwd, "rev-parse", "HEAD"));
				const branches = (await mustGit(cwd, "for-each-ref", "--format=%(refname:short)", "refs/heads"))
					.split("\n")
					.filter(Boolean);

				let input = args.trim();
				if (!input) {
					const picked = await pickWithModel(ctx, current || `(detached at ${headRef.slice(0, 12)})`, branches);
					if (!picked?.trim()) {
						ctx.ui.notify("Cancelled", "info");
						return;
					}
					input = picked.trim();
				}
				const [branch, baseArg] = input.split(/\s+/);
				const base = baseArg || headRef;
				if (!(await git(cwd, "check-ref-format", "--branch", branch)).ok) {
					ctx.ui.notify(`Invalid branch name: ${branch}`, "error");
					return;
				}

				// Already checked out in some worktree? → just move there.
				const porcelain = await mustGit(cwd, "worktree", "list", "--porcelain");
				let wtPath: string | undefined;
				let wtCur: string | undefined;
				for (const line of porcelain.split("\n")) {
					if (line.startsWith("worktree ")) wtCur = line.slice(9);
					else if (line === `branch refs/heads/${branch}`) wtPath = wtCur;
				}

				let created = false;
				if (!wtPath) {
					const dirty = (await mustGit(cwd, "status", "--porcelain")).length > 0;
					if (
						dirty &&
						!(await ctx.ui.confirm(
							"Uncommitted changes",
							"The current tree has uncommitted changes. They stay here and will NOT be in the new worktree. Continue?",
						))
					) {
						ctx.ui.notify("Cancelled", "info");
						return;
					}
					wtPath = join(dirname(mainRoot), `${basename(mainRoot)}-wt`, branch.replaceAll("/", "-"));
					if (existsSync(wtPath)) {
						ctx.ui.notify(`Path already exists (not a worktree of ${branch}): ${wtPath}`, "error");
						return;
					}
					mkdirSync(dirname(wtPath), { recursive: true });
					if (branches.includes(branch)) {
						if (baseArg) ctx.ui.notify(`Branch ${branch} exists — base ${baseArg} ignored`, "warning");
						await mustGit(cwd, "worktree", "add", wtPath, branch);
					} else {
						await mustGit(cwd, "worktree", "add", "-b", branch, wtPath, base);
					}
					created = true;
				}

				let targetCwd = subdir ? join(wtPath, subdir) : wtPath;
				if (!existsSync(targetCwd)) targetCwd = wtPath;
				if (resolve(targetCwd) === resolve(cwd)) {
					ctx.ui.notify("Already in that worktree", "info");
					return;
				}

				// Fork the session (full history) into the target cwd, or start an empty one there.
				const source = ctx.sessionManager.getSessionFile();
				let newFile: string;
				if (source && existsSync(source)) {
					newFile = SessionManager.forkFrom(source, targetCwd).getSessionFile()!;
				} else {
					const dir = SessionManager.create(targetCwd).getSessionDir();
					mkdirSync(dir, { recursive: true });
					const id = uuidv7();
					const ts = new Date().toISOString();
					newFile = join(dir, `${ts.replace(/[:.]/g, "-")}_${id}.jsonl`);
					writeFileSync(
						newFile,
						`${JSON.stringify({ type: "session", version: CURRENT_SESSION_VERSION, id, timestamp: ts, cwd: targetCwd })}\n`,
						{ flag: "wx" },
					);
				}

				const label = `${created ? "Created" : "Moved to"} worktree ${branch}${created && !branches.includes(branch) ? ` (from ${baseArg || current || headRef.slice(0, 12)})` : ""}`;
				const res = await ctx.switchSession(newFile, {
					withSession: async (next) => {
						next.ui.notify(`${label}\ncwd: ${targetCwd}`, "info");
					},
				});
				if (res.cancelled) ctx.ui.notify(`Session switch cancelled; worktree is at ${wtPath}`, "warning");
			} catch (err) {
				ctx.ui.notify(`/wt failed: ${err instanceof Error ? err.message : String(err)}`, "error");
			}
		},
	});
}
