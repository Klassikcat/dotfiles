// Every reviewer call starts a new subagent session: drop the resume id so a re-review never inherits the previous review's context.
export default {
  id: "fresh-reviewer",
  async setup(ctx) {
    await ctx.tool.hook("execute.before", (event) => {
      const a = event.input
      if (!a || (a.agent ?? a.subagent_type) !== "reviewer") return
      if (event.tool === "subagent" && "sessionID" in a) { const { sessionID, ...rest } = a; event.input = rest }
      if (event.tool === "task" && "task_id" in a) { const { task_id, ...rest } = a; event.input = rest }
    })
  },
}
