/**
 * agent-mesh: registers this pi session in ~/.local/share/agent-mesh and injects inbox messages
 * from other agent sessions (Claude Code, pi, OpenCode) as user messages. Send with `mesh send`.
 * Reload with /reload.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT = process.env.MESH_ROOT || path.join(os.homedir(), ".local/share/agent-mesh");

export default function (pi: ExtensionAPI) {
	let watcher: fs.FSWatcher | undefined;
	let inbox = "";
	let regFile = "";

	const stop = () => {
		watcher?.close();
		watcher = undefined;
		try { fs.unlinkSync(regFile); } catch {}
		try { fs.rmSync(inbox, { recursive: true }); } catch {}
	};

	pi.on("session_start", async (_event, ctx) => {
		stop();
		const id = `pi-${path.basename(ctx.cwd).replace(/[^\w.-]/g, "_").slice(0, 24)}-${crypto.randomBytes(2).toString("hex")}`;
		inbox = path.join(ROOT, "inbox", id);
		regFile = path.join(ROOT, "registry", `${id}.json`);
		process.env.MESH_ID = id; // inherited by bash tool calls, so `mesh send` knows the sender
		fs.mkdirSync(inbox, { recursive: true });
		fs.mkdirSync(path.dirname(regFile), { recursive: true });
		fs.writeFileSync(regFile, JSON.stringify({ id, kind: "pi", pid: process.pid, cwd: ctx.cwd, title: "", started: Date.now() }));

		const deliver = () => {
			for (const f of fs.readdirSync(inbox).filter((f) => f.endsWith(".json")).sort()) {
				const p = path.join(inbox, f);
				let m: { text: string };
				try { m = JSON.parse(fs.readFileSync(p, "utf8")); } catch { continue; }
				fs.unlinkSync(p);
				// two files in a burst: the first starts a turn, so isIdle() can still be stale for the second
				try {
					if (ctx.isIdle()) pi.sendUserMessage(m.text);
					else pi.sendUserMessage(m.text, { deliverAs: "followUp" });
				} catch {
					pi.sendUserMessage(m.text, { deliverAs: "followUp" });
				}
			}
		};
		watcher = fs.watch(inbox, deliver);
		deliver();
	});

	pi.on("session_shutdown", async () => stop());
	process.on("exit", stop);
}
