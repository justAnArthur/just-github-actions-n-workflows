import type { Manifest } from "../manifests/registry"
import { exec } from "../exec"
import { log } from "../github"
import { getLastStableTag } from "./get-last-stable-tag-commit"

export type LastStable = { tag: string; commit: string }

// the newest stable tag of the manifest under its name or one of its aliases
export async function findLastStable(manifest: Pick<Manifest, "name" | "scopeAliases" | "gitCommitScopeRelatedNames">, cwd?: string): Promise<LastStable> {
  const scopes = [manifest.name, ...manifest.scopeAliases, ...(manifest.gitCommitScopeRelatedNames ?? [])]
  for (const scope of scopes) {
    const found = await getLastStableTag(scope, cwd)
    if (found.commit) return found
  }
  return { tag: "", commit: "" }
}

// commit messages since `since` (a commit), or the whole history when it is empty:
// a package never released as stable (rc-only) is promoted from all of its commits
export async function getCommitMessagesSince(since: string, cwd?: string): Promise<string[]> {
  const range = since ? `${since}..HEAD` : "HEAD"
  const stdout = await exec(["git", "log", range, "--pretty=format:%B", "-z", "--"], { cwd })
  return stdout.split("\u0000").filter(Boolean)
}

export async function getCommitsFromTheLastStable(manifest: Manifest, cwd?: string): Promise<string[]> {
  const { commit } = await findLastStable(manifest, cwd)
  if (!commit) log.warn(`no stable tag found for ${manifest.name}: reading its whole history`)

  const commits = await getCommitMessagesSince(commit, cwd)
  log.debug(`found ${commits.length} commit(s) since last stable for ${manifest.name}`)
  return commits
}
