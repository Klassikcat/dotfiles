import { readFileSync, renameSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { createEffect, createMemo, createRoot, on } from "solid-js"
import { Plugin } from "@opencode/plugin/tui"

// Vertical tab widths in terminal columns. Below 12 columns OpenCode draws each tab
// as just its number or title initial (OpenCode clamps the width to 5..72).
const COLLAPSED = 5
const EXPANDED = 44
// After the active tab changes, expanded tabs stay this long before collapsing.
const COLLAPSE_AFTER_MS = 1100
// OpenCode reloads layout.json 50 ms after the last change to it, so frames closer
// than that would be merged into one jump.
const FRAME_MS = 70
const FRAMES = 6
// Default key; override with keybinds["local.tab-autocollapse.toggle"] in cli.json.
const TOGGLE_ID = "local.tab-autocollapse.toggle"
const TOGGLE_KEY = "<leader>tab"

export default Plugin.define({
  id: "local.tab-autocollapse",
  setup(context) {
    // The plugin API does not expose the vertical tab width. OpenCode keeps it in its
    // TUI layout state, and every running TUI watches this file and applies edits live.
    const stateDir = process.env.XDG_STATE_HOME ?? join(homedir(), ".local", "state")
    const file = join(stateDir, "opencode", context.app.channel, "tui", "layout.json")

    let width = COLLAPSED
    const setWidth = (next: number) => {
      width = next
      try {
        const layout = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>
        if (layout.verticalTabsWidth === next) return
        const temp = `${file}.${process.pid}.tmp`
        writeFileSync(temp, JSON.stringify({ ...layout, verticalTabsWidth: next }))
        renameSync(temp, file)
      } catch (error) {
        context.ui.toast.show({ title: "Tab auto-collapse", message: String(error), variant: "error" })
      }
    }

    let frames: ReturnType<typeof setInterval> | undefined
    const animateTo = (target: number) => {
      clearInterval(frames)
      const from = width
      if (from === target) return
      let frame = 0
      frames = setInterval(() => {
        frame++
        const progress = frame / FRAMES
        const eased = 1 - (1 - progress) ** 3
        setWidth(Math.round(from + (target - from) * eased))
        if (frame >= FRAMES) clearInterval(frames)
      }, FRAME_MS)
    }

    let open = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const expand = () => {
      open = true
      clearTimeout(timer)
      clearInterval(frames)
      setWidth(EXPANDED)
    }
    const collapse = () => {
      open = false
      clearTimeout(timer)
      animateTo(COLLAPSED)
    }

    setWidth(COLLAPSED)

    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: TOGGLE_ID,
          title: "Toggle vertical tabs",
          group: "Session",
          bind: TOGGLE_KEY,
          palette: true,
          run: () => (open ? collapse() : expand()),
        },
      ],
      bindings: [TOGGLE_ID],
    }))

    const dispose = createRoot((dispose) => {
      // OpenCode's active tab is the root of the open session, so entering or leaving
      // a subagent session stays on the same tab. The memo ignores those navigations.
      const activeTab = createMemo(() => {
        const route = context.ui.router.current()
        return route?.type === "session" ? context.data.session.root(route.sessionID) : undefined
      })
      createEffect(
        on(
          activeTab,
          (sessionID) => {
            if (!sessionID || !open) return
            clearTimeout(timer)
            timer = setTimeout(collapse, COLLAPSE_AFTER_MS)
          },
          { defer: true },
        ),
      )
      return dispose
    })

    return () => {
      clearTimeout(timer)
      clearInterval(frames)
      dispose()
    }
  },
})
