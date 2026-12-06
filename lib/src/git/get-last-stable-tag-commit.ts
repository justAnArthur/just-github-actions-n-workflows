import { exec } from "../exec"
import { log } from "../github"

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

// newest stable `<scope>@x.y.z` tag and its commit; empty strings when there is none
export async function getLastStableTag(scope: string, cwd?: string): Promise<{ tag: string; commit: string }> {
  log.debug(`looking for last stable tag for scope: ${scope}`)

  const tagListOutput = await exec(["git", "tag", "--list", `${scope}@*`, "--sort=-creatordate"], { cwd })
  const stablePattern = new RegExp(`^${escapeRegExp(scope)}@[0-9]+\\.[0-9]+\\.[0-9]+$`)

  const latestTag = tagListOutput
    .split("\n")
    .map((t) => t.trim())
    .find((t) => stablePattern.test(t))

  if (!latestTag) {
    log.debug(`no stable tag found for scope: ${scope}`)
    return { tag: "", commit: "" }
  }

  const commit = (await exec(["git", "rev-list", "-n", "1", `refs/tags/${latestTag}`], { cwd })).trim()
  log.debug(`latest stable tag: ${latestTag} (${commit})`)
  return { tag: latestTag, commit }
}

export async function getLastStableTagCommit(scope: string, cwd?: string): Promise<string> {
  return (await getLastStableTag(scope, cwd)).commit
}
