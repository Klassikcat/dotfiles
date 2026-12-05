// Antigravity (agy) as a pi model provider over ACP (Agent Client Protocol, JSON-RPC on stdio).
// Antigravity runs its own tools; pi only shows its output. Each pi session maps to one
// Antigravity conversation (persisted in ~/.pi/agent/antigravity-sessions.json) so it resumes.
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import {
	type Api,
	type AssistantMessage,
	type AssistantMessageEventStream,
	createAssistantMessageEventStream,
	type Message,
	type Model,
	type SimpleStreamOptions,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionUIContext } from "@earendil-works/pi-coding-agent";

const PROVIDER = "antigravity";
const MAP_FILE = join(homedir(), ".pi/agent/antigravity-sessions.json");

// shortcut: static list taken from `agy acp` (v1.5.22): base model -> supported thought_level values
// (null = no thinking level). Refresh when agy adds models.
const MODELS: [string, string, string[] | null][] = [
	["gemini-4-neon", "Gemini 4 Neon", ["low", "medium", "high", "xhigh"]],
	["gemini-4-carbon", "Gemini 4 Carbon", ["low", "medium", "high"]],
	["gemini-4-hydrogen", "Gemini 4 Hydrogen", ["low", "medium", "high", "xhigh"]],
	["gemini-pro-orchestrator-neon", "Orchestrator (Neon)", null],
	["gemini-pro-orchestrator", "Orchestrator (Carbon)", null],
	["gemini-pro-orchestrator-argon", "Orchestrator (Argon)", null],
	["claude-opus-5-5", "Claude Opus 5.5", ["low", "medium", "high"]],
	["claude-sonnet-5-5", "Claude Sonnet 5.5", ["low", "medium", "high"]],
];
const LEVELS = new Map(MODELS.map(([id, , levels]) => [id, levels]));

/** pi thinking level -> nearest thought_level the model accepts. */
function thoughtLevel(modelId: string, piLevel: string | undefined): string | undefined {
	const levels = LEVELS.get(modelId);
	if (!levels || !piLevel || piLevel === "off") return undefined;
	if (levels.includes(piLevel)) return piLevel;
	return piLevel === "minimal" ? levels[0] : levels[levels.length - 1]; // xhigh/max on a model without them
}

type Handler = (update: any) => void;

class AcpClient {
	private proc?: ChildProcess;
	private nextId = 1;
	private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
	private ready?: Promise<void>;
	handlers = new Map<string, Handler>(); // acp sessionId -> active turn
	ui?: ExtensionUIContext;

	start(): Promise<void> {
		if (this.ready) return this.ready;
		const proc = spawn("agy", ["acp"], { stdio: ["pipe", "pipe", "ignore"] });
		this.proc = proc;
		const fail = (err: Error) => {
			for (const p of this.pending.values()) p.reject(err);
			this.pending.clear();
			this.ready = undefined;
			this.proc = undefined;
		};
		proc.on("error", fail);
		proc.on("exit", (code) => fail(new Error(`agy acp exited (code ${code})`)));
		createInterface({ input: proc.stdout! }).on("line", (line) => {
			let msg: any;
			try {
				msg = JSON.parse(line);
			} catch {
				return;
			}
			if (msg.method === undefined) {
				const p = this.pending.get(msg.id);
				if (!p) return;
				this.pending.delete(msg.id);
				msg.error ? p.reject(new Error(msg.error.message ?? JSON.stringify(msg.error))) : p.resolve(msg.result);
			} else if (msg.method === "session/update") {
				this.handlers.get(msg.params.sessionId)?.(msg.params.update);
			} else if (msg.method === "session/request_permission") {
				void this.askPermission(msg);
			} else if (msg.id !== undefined) {
				this.write({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Method not found" } });
			}
		});
		this.ready = this.request("initialize", { protocolVersion: 1, clientCapabilities: {} }).then(() => {});
		return this.ready;
	}

	private async askPermission(msg: any) {
		const { toolCall, options } = msg.params;
		let optionId: string | undefined;
		if (this.ui) {
			const labels = options.map((o: any) => o.name);
			const pick = await this.ui.select(`Antigravity: ${toolCall?.title ?? toolCall?.name ?? "tool"}`, labels);
			optionId = options.find((o: any) => o.name === pick)?.optionId;
		}
		// No UI or dismissed: reject.
		optionId ??= options.find((o: any) => String(o.kind).startsWith("reject"))?.optionId;
		this.write({
			jsonrpc: "2.0",
			id: msg.id,
			result: { outcome: optionId ? { outcome: "selected", optionId } : { outcome: "cancelled" } },
		});
	}

	private write(obj: unknown) {
		this.proc?.stdin?.write(`${JSON.stringify(obj)}\n`);
	}

	request(method: string, params: unknown): Promise<any> {
		const id = this.nextId++;
		return new Promise((resolve, reject) => {
			this.pending.set(id, { resolve, reject });
			this.write({ jsonrpc: "2.0", id, method, params });
		});
	}

	notify(method: string, params: unknown) {
		this.write({ jsonrpc: "2.0", method, params });
	}

	stop() {
		this.proc?.kill();
	}
}

const client = new AcpClient();
const loaded = new Map<string, { acpId: string; model?: string; level?: string }>(); // pi session -> live ACP session

function readMap(): Record<string, string> {
	try {
		return existsSync(MAP_FILE) ? JSON.parse(readFileSync(MAP_FILE, "utf8")) : {};
	} catch {
		return {};
	}
}

function textOf(m: Message): string {
	if (typeof (m as any).content === "string") return (m as any).content;
	return ((m as any).content ?? [])
		.filter((c: any) => c.type === "text")
		.map((c: any) => c.text)
		.join("\n");
}

/** Get (or create/load) the ACP session for this pi session. Returns whether it is fresh. */
async function acpSession(piId: string, cwd: string): Promise<{ acpId: string; fresh: boolean }> {
	const live = loaded.get(piId);
	if (live) return { acpId: live.acpId, fresh: false };
	const saved = readMap()[piId];
	if (saved) {
		try {
			// History replay arrives as session/update; no handler is registered yet, so it is dropped.
			await client.request("session/load", { sessionId: saved, cwd, mcpServers: [] });
			loaded.set(piId, { acpId: saved });
			return { acpId: saved, fresh: false };
		} catch {
			// Conversation gone on the agy side: start a new one below.
		}
	}
	const res = await client.request("session/new", { cwd, mcpServers: [] });
	loaded.set(piId, { acpId: res.sessionId });
	writeFileSync(MAP_FILE, JSON.stringify({ ...readMap(), [piId]: res.sessionId }, null, 2));
	return { acpId: res.sessionId, fresh: true };
}

function streamAntigravity(model: Model<Api>, context: TranscriptContext, options?: SimpleStreamOptions): AssistantMessageEventStream {
	const stream = createAssistantMessageEventStream();
	const output: AssistantMessage = {
		role: "assistant",
		content: [],
		api: model.api,
		provider: model.provider,
		model: model.id,
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "pending",
		timestamp: Date.now(),
	};

	(async () => {
		let acpId: string | undefined;
		const signal = options?.signal;
		const onAbort = () => acpId && client.notify("session/cancel", { sessionId: acpId });
		try {
			const msgs = context.messages.filter((m) => m.role === "user" || m.role === "assistant");
			let lastAssistant = -1;
			msgs.forEach((m, i) => m.role === "assistant" && (lastAssistant = i));
			const newUser = msgs.slice(lastAssistant + 1).map(textOf).join("\n\n");
			if (!newUser.trim()) throw new Error("antigravity: no new user message to send");

			await client.start();
			const piId = options?.sessionId ?? "ephemeral";
			const s = await acpSession(piId, process.cwd());
			acpId = s.acpId;
			const live = loaded.get(piId)!;
			if (live.model !== model.id) {
				await client.request("session/set_config_option", { sessionId: acpId, configId: "model", value: model.id });
				if (!live.model) {
					await client.request("session/set_config_option", { sessionId: acpId, configId: "mode", value: "auto" });
				}
				live.model = model.id;
				live.level = undefined; // agy resets thought_level to the model default on switch
			}
			const level = thoughtLevel(model.id, options?.reasoning);
			if (level && live.level !== level) {
				await client.request("session/set_config_option", { sessionId: acpId, configId: "thought_level", value: level });
				live.level = level;
			}

			// Fresh agy conversation inside an existing pi session (e.g. model switched mid-session): pass prior turns.
			let promptText = newUser;
			const prior = msgs.slice(0, lastAssistant + 1);
			if (s.fresh && prior.length) {
				const history = prior.map((m) => `[${m.role}]\n${textOf(m)}`).join("\n\n");
				promptText = `<previous_conversation>\n${history}\n</previous_conversation>\n\n${newUser}`;
			}

			stream.push({ type: "start", partial: output });
			let open: { type: "text" | "thinking"; index: number } | undefined;
			const closeBlock = () => {
				if (!open) return;
				const block: any = output.content[open.index];
				if (open.type === "text") stream.push({ type: "text_end", contentIndex: open.index, content: block.text, partial: output });
				else stream.push({ type: "thinking_end", contentIndex: open.index, content: block.thinking, partial: output });
				open = undefined;
			};
			const append = (type: "text" | "thinking", delta: string) => {
				if (!delta) return;
				if (open?.type !== type) {
					closeBlock();
					output.content.push(type === "text" ? { type: "text", text: "" } : { type: "thinking", thinking: "" });
					open = { type, index: output.content.length - 1 };
					stream.push({ type: `${type}_start`, contentIndex: open.index, partial: output });
				}
				const block: any = output.content[open.index];
				if (type === "text") block.text += delta;
				else block.thinking += delta;
				stream.push({ type: `${type}_delta`, contentIndex: open.index, delta, partial: output });
			};

			client.handlers.set(acpId, (u) => {
				void options?.onProviderStreamEvent?.(u, model);
				switch (u.sessionUpdate) {
					case "agent_message_chunk":
						if (u.content?.type === "text") append("text", u.content.text);
						break;
					case "agent_thought_chunk":
						if (u.content?.type === "text") append("thinking", u.content.text);
						break;
					// Antigravity's own tool activity is shown as thinking, never as pi tool calls.
					case "tool_call":
						append("thinking", `\n▸ ${u.title ?? u.name ?? "tool"}\n`);
						break;
					case "tool_call_update":
						if (u.status === "failed") append("thinking", `  ✗ ${u.title ?? u.name ?? "tool"} failed\n`);
						break;
				}
			});

			if (signal?.aborted) throw new Error("Request was aborted");
			signal?.addEventListener("abort", onAbort, { once: true });
			const result = await client.request("session/prompt", {
				sessionId: acpId,
				prompt: [{ type: "text", text: promptText }],
			});
			closeBlock();

			const u = result?.usage ?? {};
			output.usage.cacheRead = u.cachedReadTokens ?? 0;
			output.usage.cacheWrite = u.cachedWriteTokens ?? 0;
			output.usage.input = Math.max(0, (u.inputTokens ?? 0) - output.usage.cacheRead);
			output.usage.output = u.outputTokens ?? 0;
			output.usage.reasoning = u.thoughtTokens;
			output.usage.totalTokens = output.usage.input + output.usage.output + output.usage.cacheRead + output.usage.cacheWrite;

			if (result?.stopReason === "cancelled" || signal?.aborted) throw new Error("Request was aborted");
			output.stopReason = result?.stopReason === "max_tokens" ? "length" : "stop";
			output.rawStopReason = result?.stopReason;
			stream.push({ type: "done", reason: output.stopReason, message: output });
		} catch (error) {
			output.stopReason = signal?.aborted ? "aborted" : "error";
			output.errorMessage = error instanceof Error ? error.message : JSON.stringify(error);
			stream.push({ type: "error", reason: output.stopReason, error: output });
		} finally {
			if (acpId) client.handlers.delete(acpId);
			signal?.removeEventListener("abort", onAbort);
			stream.end();
		}
	})();

	return stream;
}

export default function (pi: ExtensionAPI) {
	pi.registerProvider(PROVIDER, {
		name: "Antigravity (ACP)",
		baseUrl: "acp://agy",
		apiKey: "not-used",
		api: "antigravity-acp",
		models: MODELS.map(([id, name, levels]) => ({
			id,
			name,
			reasoning: levels !== null,
			// Hide pi levels agy has no equivalent for; offer xhigh only where agy accepts it.
			...(levels && {
				thinkingLevelMap: { off: null, minimal: null, ...(levels.includes("xhigh") && { xhigh: "xhigh" }) },
			}),
			input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 1048576,
			maxTokens: 65536,
		})),
		streamSimple: streamAntigravity,
	});
	pi.on("session_start", (_e, ctx) => {
		if (ctx.hasUI !== false) client.ui = ctx.ui;
	});
	// Extensions are re-instantiated on new/resume/fork/reload, so always release this instance's agy process.
	pi.on("session_shutdown", () => client.stop());
}
