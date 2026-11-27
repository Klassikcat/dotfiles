import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename } from "node:path";

const runner = "~/.config/opencode2/bin/verify-queue";
const prefixes = JSON.parse(readFileSync(new URL("../bin/verify-commands.json", import.meta.url), "utf8"));
const runnerPaths = [runner, runner.replace("~", homedir()), runner.replace("~", "$HOME"), runner.replace("~", "${HOME}")];

// Recognize ordinary command segments, not arbitrary shell programs or aliases.
function scan(command) {
  const tokens = command.replace(/\\\n/g, "").match(/#[^\n]*|[;&|()\n]+|(?:"(?:\\.|[^"\\])*"|'[^']*'|\\[^\n]|[^\s;&|()"'\\])+/g) ?? [];
  const segments = [[]];
  let compound = false;
  for (const token of tokens) {
    if (token.startsWith("#")) continue;
    if (/^[;&|()\n]+$/.test(token)) {
      if (/[^\n]/.test(token)) compound = true;
      segments.push([]);
    } else {
      segments.at(-1).push(token.replace(/"([^"\\]*)"|'([^']*)'/g, (_, double, single) => double ?? single));
    }
  }
  const commands = segments.filter((words) => words.length);
  const heads = commands.map((words) => {
    const index = words.findIndex((word) => !/^[A-Za-z_]\w*=/.test(word) && word !== "env" && word !== "command");
    return index === -1 ? [] : words.slice(index);
  });
  return { commands, heads, compound };
}

function check(command) {
  const { commands, heads, compound } = scan(command);
  const wrapped = heads.some(([name]) => runnerPaths.includes(name));
  if (wrapped && (compound || commands.length !== 1)) {
    throw new Error(`Run ${runner} as one command without shell operators; use the shell tool's workdir and background option.`);
  }
  // Do not mistake here-document payload lines for executable commands.
  if (!commands.some((words) => words.some((word) => word.startsWith("<<"))) && heads.some(([name, ...args]) =>
    name && prefixes.some(([exe, ...sub]) => basename(name) === exe && sub.every((word, i) => word === args[i]))
  )) {
    throw new Error(`Submit test/build through ${runner} <command> [args...] and wait for its exit.`);
  }
  return wrapped;
}

export default {
  id: "verify-queue",
  async setup(ctx) {
    await ctx.tool.hook("execute.before", (event) => {
      if (event.tool !== "shell" || typeof event.input?.command !== "string") return;
      if (check(event.input.command)) event.input = { ...event.input, timeout: 0 };
    });
    await ctx.shell.hook("create.before", (event) => { check(event.command); });
  },
};
