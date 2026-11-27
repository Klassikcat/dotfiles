import { spawn, spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import plugin from "../plugins/verify-queue.js";

const runner = fileURLToPath(new URL("../bin/verify-queue", import.meta.url));

async function until(ready) {
  for (let i = 0; i < 250; i++) {
    if (ready()) return;
    await sleep(20);
  }
  assert.fail("timed out waiting for queue event");
}

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), "verify-queue-"));
  const bin = join(home, "bin");
  const log = join(home, "order");
  const configure = (value) => {
    const profile = join(home, ".config/opencode2");
    mkdirSync(profile, { recursive: true });
    writeFileSync(join(profile, "verify-concurrency.json"), JSON.stringify(value));
  };
  const release = (name = "first") => writeFileSync(join(home, `release-${name}`), "");
  mkdirSync(bin);
  writeFileSync(log, "");
  writeFileSync(join(bin, "go"), `#!/usr/bin/python3
import os, sys, time
from pathlib import Path
home = Path.home()
job = sys.argv[2]
with (home / "order").open("a") as log:
    print("start", job, os.getcwd(), file=log, flush=True)
    if job in ("first", "held"):
        while not (home / ("release-" + job)).exists():
            time.sleep(0.02)
    print("end", job, file=log, flush=True)
sys.exit(17 if job == "first" else 0)
`, { mode: 0o755 });
  const env = { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}` };
  const children = [];
  t.after(async () => {
    release("first");
    release("held");
    for (const job of children) job.proc.kill("SIGKILL");
    await Promise.allSettled(children.map((job) => job.done));
    rmSync(home, { recursive: true, force: true });
  });
  function start(name) {
    const cwd = join(home, `worktree ${name}`);
    mkdirSync(cwd);
    const proc = spawn(runner, ["go", "test", name], { env, cwd });
    const job = { proc, cwd, stderr: "" };
    proc.stderr.on("data", (data) => { job.stderr += data; });
    job.done = new Promise((resolve, reject) => {
      proc.on("error", reject);
      proc.on("close", (code, signal) => resolve({ code, signal }));
    });
    children.push(job);
    return job;
  }
  return { start, order: () => readFileSync(log, "utf8"), release, configure, home, env };
}

test("independent worktrees run FIFO, waiting through the prior command's exit", async (t) => {
  const { start, order, release } = fixture(t);
  const first = start("first");
  await until(() => order().startsWith("start first "));
  const second = start("second");
  await until(() => second.stderr.includes("queued"));
  const third = start("third");
  await until(() => third.stderr.includes("queued"));
  assert.equal(order(), `start first ${first.cwd}\n`);
  release();
  assert.deepEqual(await first.done, { code: 17, signal: null });
  assert.equal((await second.done).code, 0);
  assert.equal((await third.done).code, 0);
  assert.equal(order(), `start first ${first.cwd}\nend first\nstart second ${second.cwd}\nend second\nstart third ${third.cwd}\nend third\n`);
});

test("an integer limit permits parallel processes but admits waiters FIFO", async (t) => {
  const { start, order, release, configure } = fixture(t);
  configure(2);
  const first = start("first");
  await until(() => order().includes("start first "));
  const held = start("held");
  await until(() => order().includes("start held "));
  const third = start("third");
  await until(() => third.stderr.includes("queued"));
  const fourth = start("fourth");
  await until(() => fourth.stderr.includes("queued"));
  assert.equal(order(), `start first ${first.cwd}\nstart held ${held.cwd}\n`);
  release("held");
  for (const job of [held, third, fourth]) assert.equal((await job.done).code, 0);
  assert.equal(order(), `start first ${first.cwd}\nstart held ${held.cwd}\nend held\nstart third ${third.cwd}\nend third\nstart fourth ${fourth.cwd}\nend fourth\n`);
  release();
  assert.equal((await first.done).code, 17);
});

test("the concurrency setting only accepts positive JSON integers", (t) => {
  const { home, env, configure } = fixture(t);
  for (const value of [0, -1, 1.5, "2", true, null]) {
    configure(value);
    const result = spawnSync(runner, ["go", "test", "third"], { cwd: home, env, encoding: "utf8" });
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /must contain a positive integer/);
  }
  assert.throws(() => readFileSync(join(home, ".local/state/opencode2/verify-queue/gate")), { code: "ENOENT" });
});

test("skips a dead waiter and keeps a killed submitter's slot until its build exits", async (t) => {
  const { start, order, release } = fixture(t);
  const first = start("first");
  await until(() => order().startsWith("start first "));
  const cancelled = start("cancelled");
  await until(() => cancelled.stderr.includes("queued"));
  cancelled.proc.kill("SIGKILL");
  assert.equal((await cancelled.done).signal, "SIGKILL");
  first.proc.kill("SIGKILL");
  // 'close' can wait for the still-running command's output descriptors.
  const last = start("last");
  await until(() => last.stderr.includes("queued"));
  assert.equal(order(), `start first ${first.cwd}\n`);
  release();
  assert.equal((await last.done).code, 0);
  assert.equal(order(), `start first ${first.cwd}\nend first\nstart last ${last.cwd}\nend last\n`);
});

test("non-verification and watch commands cannot enter the queue", (t) => {
  const { home, env } = fixture(t);
  for (const argv of [["npm", "install"], ["sh", "-c", "go test && git push"], ["npm", "run", "deploy"], ["node", "--test", "--watch"], ["go", "run", "./cmd/server"]]) {
    const result = spawnSync(runner, argv, { cwd: home, env, encoding: "utf8" });
    assert.equal(result.status, 2, result.stderr);
  }
  assert.throws(() => readFileSync(join(home, ".local/state/opencode2/verify-queue/gate")), { code: "ENOENT" });
});

test("V2 guard preserves native background mode, disables timeouts, and rejects shell detachment", async () => {
  let beforeTool, beforeShell;
  await plugin.setup({
    tool: { hook: (_name, callback) => { beforeTool = callback; } },
    shell: { hook: (_name, callback) => { beforeShell = callback; } },
  });
  for (const command of ["go test ./...", "cd /somewhere && FOO=bar command pnpm run build", "env CI=1 node --test spec.mjs"]) {
    assert.throws(() => beforeShell({ command }), /Submit test\/build/);
  }
  beforeShell({ command: "echo 'go test ./...'" });
  beforeShell({ command: "cat <<'EOF'\ngo test ./...\nEOF" });
  const command = "~/.config/opencode2/bin/verify-queue npm test";
  for (const background of [true, false]) {
    const event = { tool: "shell", input: { command, workdir: "/work", timeout: 150, background } };
    beforeTool(event);
    assert.deepEqual(event.input, { command, workdir: "/work", timeout: 0, background });
  }
  assert.throws(() => beforeShell({ command: `${command} &` }), /without shell operators/);
});
