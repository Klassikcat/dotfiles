import { execFile } from "node:child_process"
import { promisify } from "node:util"

const exec = promisify(execFile)

export async function reviewBranch(cwd: string) {
  const branch = await exec("git", ["symbolic-ref", "--quiet", "HEAD"], { cwd }).catch(() => undefined)
  return (branch ?? await exec("git", ["rev-parse", "--verify", "HEAD"], { cwd })).stdout.trimEnd()
}

export async function resolveReviewBase(cwd: string, requested?: string) {
  const git = async (...args: string[]) => (await exec("git", args, { cwd })).stdout.trimEnd()
  const resolveCommit = (ref: string) =>
    git("rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`)

  if (requested) {
    const commit = await resolveCommit(requested).catch(() => undefined)
    if (!commit) throw new Error(`Unknown Git base: ${requested}`)
    const revision = await git("merge-base", commit, "HEAD").catch(() => undefined)
    if (!revision) throw new Error(`No common commit between ${requested} and this worktree's HEAD.`)
    return { revision, label: requested }
  }

  if (!(await resolveCommit("HEAD").catch(() => undefined))) {
    return { revision: await git("hash-object", "-t", "tree", "/dev/null"), label: "empty tree" }
  }

  const branch = await git("symbolic-ref", "--quiet", "HEAD").catch(() => undefined)
  const history = branch ? (await git("reflog", "show", "--format=%gs", branch)).split("\n") : []
  // The branch reflog records where a rebase landed, but not which named target the user chose.
  const rebased = history.some((entry) => /^[^:]*(?:\brebase\b[^:]*:|\(finish\): .* onto [a-f0-9]+$)/.test(entry))
  if (rebased) {
    throw new Error("This branch was rebased. Confirm its current review target with /hunk base:<branch-or-commit>.")
  }
  const source = history.at(-1)?.match(/^branch: Created from (.+)$/)?.[1]
  if (source && source !== "HEAD") {
    const ref = await git("rev-parse", "--symbolic-full-name", "--verify", "--end-of-options", source)
      .catch(() => undefined)
    if (ref && ref !== branch) {
      const revision = await git("merge-base", ref, "HEAD").catch(() => undefined)
      if (revision) return { revision, label: source }
    }
  }

  throw new Error("Git has no usable source branch record. Specify /hunk base:<branch-or-commit>.")
}

export async function hasReviewChanges(cwd: string, revision: string) {
  const tracked = await exec("git", ["diff", "--name-only", revision, "--"], { cwd })
  if (tracked.stdout) return true
  const untracked = await exec("git", ["ls-files", "--others", "--exclude-standard", "--directory", "--no-empty-directory"], { cwd })
  return Boolean(untracked.stdout)
}
