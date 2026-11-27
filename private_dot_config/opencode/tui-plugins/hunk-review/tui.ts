import { execFile } from "node:child_process"
import { setTimeout as delay } from "node:timers/promises"
import { promisify } from "node:util"
import { Plugin } from "@opencode/plugin/tui"
import { hasReviewChanges, resolveReviewBase, reviewBranch } from "./review-base.ts"

const exec = promisify(execFile)
const verdicts = ["approved", "request_change", "architecture_issue", "pending", "test_required"] as const
type Verdict = (typeof verdicts)[number]
type Outcome = "succeeded" | "failed" | "interrupted" | "deleted"
type Round = {
  window: string
  generation: string
  branch?: string
  base?: string
  baseRevision?: string
  requestedBase?: string
  reviewer: string
  verdict: Verdict
  outcome?: Outcome
}
type HunkWindow = {
  sessionId: string
  repoRoot: string
  snapshot?: { state?: { reviewPublication?: { generation: string } } }
}

async function hunkWindows() {
  const { stdout } = await exec("hunk", ["session", "list", "--json"], { maxBuffer: 16 * 1024 * 1024 })
  return (JSON.parse(stdout) as { sessions: HunkWindow[] }).sessions
}

function generationOf(window: HunkWindow | undefined) {
  return window?.snapshot?.state?.reviewPublication?.generation
}

async function openHunk(cwd: string, previous: HunkWindow[], base: { revision: string; label: string }) {
  await exec("kitty", [
    "--detach", "--session", "none", "--title", `Hunk review · base: ${base.label}`,
    "--working-directory", cwd, "hunk", "diff", "--watch", "--agent-notes", base.revision,
  ])
  const known = new Set(previous.map((window) => window.sessionId))
  const deadline = Date.now() + 8000
  while (Date.now() < deadline) {
    const windows = (await hunkWindows()).filter((window) => window.repoRoot === cwd && !known.has(window.sessionId))
    if (windows.length > 1) throw new Error("Multiple new Hunk windows matched this worktree. Close them and run /hunk again.")
    const generation = generationOf(windows[0])
    if (generation && windows.length === 1) return { window: windows[0].sessionId, generation }
    await delay(200)
  }
  throw new Error("Hunk did not register a review window. Check the Kitty window and run /hunk again.")
}

function reviewerPrompt(window: string) {
  const target = JSON.stringify(window)
  return `The user asked you, the reviewer agent, to independently review the current worktree alongside them. The user is writing their own notes in Hunk.

Use the hunk-review skill and review the diff open in Hunk session ${target}. Start with hunk session review ${target} --json, then read the relevant diff and source. Follow your normal read-only review process. For each evidenced finding, publish an inline Hunk note to this exact session using hunk session comment apply ${target} --stdin (include "author": "reviewer" on each note). Do not publish comments to any other session, edit worktree files, or set the user's final verdict. Leave no finding notes if there are no findings. In your final reply summarize the review and say whether the inline notes were published.`
}

export default Plugin.define({
  id: "local.hunk-review",
  setup(context) {
    // OpenCode 2.4.2 starts tracking location changes on the first access.
    void context.location

    const [rounds, updateRounds] = context.storage.store<Record<string, Round>>("rounds", { initial: {} })
    const starting = new Set<string>()
    const show = (message: string, variant: "info" | "error" = "info") =>
      context.ui.toast.show({ title: "Hunk review", message, variant, duration: 8000 })
    const saveOutcome = (cwd: string, id: string, outcome: Outcome) =>
      updateRounds((draft) => {
        if (draft[cwd]?.reviewer === id) draft[cwd].outcome = outcome
      })
    const notifyReviewer = (id: string, outcome: Outcome, message: string, variant?: "error") => {
      const round = Object.entries(rounds).find(([, review]) => review.reviewer === id)
      if (!round) return
      void saveOutcome(round[0], id, outcome).catch((error) => show(String(error), "error"))
      show(`${context.ui.format.path(round[0])}: ${message}`, variant)
    }
    const stop = [
      context.data.on("session.execution.succeeded", ({ data }) =>
        notifyReviewer(data.sessionID, "succeeded", "Reviewer finished. Save your verdict with /hunk review:<result>.")),
      context.data.on("session.execution.failed", ({ data }) =>
        notifyReviewer(data.sessionID, "failed", "Reviewer failed. See its OpenCode session; use /hunk new to retry.", "error")),
      context.data.on("session.execution.interrupted", ({ data }) =>
        notifyReviewer(data.sessionID, "interrupted", "Reviewer was interrupted. Use /hunk new to retry.", "error")),
    ]

    async function reviewerState(cwd: string, round: Round) {
      if (round.outcome) return round.outcome
      let outcome: Outcome | undefined
      try {
        const reviewer = await context.client.session.get({ sessionID: round.reviewer })
        if ((reviewer.time.busy ?? 0) > (reviewer.time.idle ?? 0)) return "running"
        outcome = reviewer.outcome
      } catch (error) {
        if (!(error && typeof error === "object" && "_tag" in error && error._tag === "SessionNotFoundError")) throw error
        outcome = "deleted"
      }
      if (!outcome) return "not started"
      await saveOutcome(cwd, round.reviewer, outcome)
      return outcome
    }

    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "local.hunk-review.open",
          title: "Review the current worktree in Hunk",
          palette: true,
          slash: { name: "hunk", arguments: true },
          async run(input) {
            const action = input?.trim() ?? ""
            const verdict = verdicts.find((value) => action === `review:${value}`)
            const requestedBase = action.startsWith("base:") ? action.slice("base:".length).trim() : undefined
            if (action && action !== "status" && action !== "new" && !verdict && !requestedBase) {
              show(`Use /hunk, /hunk status, /hunk new, /hunk base:<ref>, or /hunk review:<${verdicts.join("|")}>.`, "error")
              return
            }
            let lockedWorktree: string | undefined
            try {
              const route = context.ui.router.current()
              const location = route?.type === "session"
                ? (await context.client.session.get({ sessionID: route.sessionID })).location
                : context.location ?? context.data.location.default()
              const worktree = await exec("git", ["rev-parse", "--show-toplevel"], {
                cwd: location.directory,
              }).catch(() => undefined)
              if (!worktree) throw new Error("The current OpenCode location is not a local Git worktree.")
              const cwd = worktree.stdout.replace(/\n$/, "")
              if (starting.has(cwd)) {
                show("A Hunk review is already opening for this worktree.")
                return
              }
              starting.add(cwd)
              lockedWorktree = cwd

              const branch = await reviewBranch(cwd)
              const current = rounds[cwd]
              const sameBranch = current?.branch === branch
              if ((verdict || action === "status") && !sameBranch) {
                throw new Error("No review for the current branch. Run /hunk first.")
              }
              const outcome = current ? await reviewerState(cwd, current) : undefined
              const baseLabel = current?.base ? ` · base: ${current.base}` : ""
              if (current && (verdict || action === "status")) {
                if (verdict) {
                  const base = await resolveReviewBase(cwd, current.requestedBase)
                  if (base.revision !== current.baseRevision) {
                    throw new Error("The review base changed. Run /hunk new to review the current diff.")
                  }
                  if (verdict !== "pending") {
                    if (outcome === "running") throw new Error("The reviewer is still running. Wait before saving a final verdict.")
                    if (outcome !== "succeeded") throw new Error(`Reviewer: ${outcome}. Run /hunk new to retry.`)
                    const window = (await hunkWindows()).find((entry) => entry.sessionId === current.window)
                    if (generationOf(window) !== current.generation) {
                      throw new Error("The reviewed diff changed or its window closed. Run /hunk new to review the current diff.")
                    }
                  }
                  await updateRounds((draft) => {
                    if (draft[cwd]?.reviewer !== current.reviewer) throw new Error("The review round changed. Try again.")
                    draft[cwd].verdict = verdict
                  })
                }
                show(`${verdict ?? current.verdict} · recorded review${baseLabel} · reviewer: ${outcome} · ${current.reviewer}`)
                return
              }

              if (outcome === "running") {
                show(sameBranch ? "The reviewer is still running." : "A reviewer is still running for another branch in this worktree.")
                return
              }
              const baseOverride = requestedBase ?? (sameBranch ? current?.requestedBase : undefined)
              const base = await resolveReviewBase(cwd, baseOverride)
              const windows = await hunkWindows()
              const window = current && windows.find((entry) => entry.sessionId === current.window)
              if (!action && current && sameBranch && current.baseRevision === base.revision && window && outcome !== "deleted") {
                const status = window && generationOf(window) !== current.generation
                  ? "Diff changed · start a fresh round with /hunk new when the reviewer finishes"
                  : current.verdict
                show(`${status}${baseLabel} · reviewer: ${outcome} · ${current.reviewer}`)
                return
              }
              if (!(await hasReviewChanges(cwd, base.revision))) throw new Error(`No changes to review against ${base.label}.`)

              const revision = await openHunk(cwd, windows, base)
              const session = await context.client.session.create({
                location: { directory: cwd },
                title: "Hunk reviewer",
                agent: "reviewer",
              })
              await updateRounds((draft) => {
                draft[cwd] = {
                  ...revision, branch, base: base.label, baseRevision: base.revision,
                  requestedBase: baseOverride, reviewer: session.id, verdict: "pending",
                }
              })
              await context.client.session.prompt({ sessionID: session.id, text: reviewerPrompt(revision.window) })
              show(`pending · base: ${base.label} · Reviewer started. In Hunk, press c and Ctrl+S to leave your own note.`)
            } catch (error) {
              show(error instanceof Error ? error.message : String(error), "error")
            } finally {
              if (lockedWorktree) starting.delete(lockedWorktree)
            }
          },
        },
      ],
    }))
    return () => stop.forEach((unsubscribe) => unsubscribe())
  },
})
