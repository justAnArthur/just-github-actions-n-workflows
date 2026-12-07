import { exec } from "../exec"
import { log } from "../github"
import { compareSemver } from "../version/compare-semver"
import { type ParsedVersion, parseSemver } from "../version/parse-semver"
import { versionFromTag } from "./tag-utils"

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

// the highest stable version in `tags`: by version, not by date, so a hotfix tag on an
// older line (2.23.2 created after 2.32.0) is not taken for the newest release
function highestStable(tags: string, stablePattern: RegExp): string | undefined {
  let best: { tag: string; version: ParsedVersion } | undefined
  for (const tag of tags.split("\n").map((t) => t.trim())) {
    if (!stablePattern.test(tag)) continue
    const version = parseSemver(versionFromTag(tag))
    if (version && (!best || compareSemver(version, best.version) > 0)) best = { tag, version }
  }
  return best?.tag
}

// highest stable `<scope>@x.y.z` tag and its commit; empty strings when there is none.
// tags in HEAD's history win, so another branch's release (a hotfix) is not this one's;
// all tags are the fallback when none is (a shallow checkout).
export async function getLastStableTag(scope: string, cwd?: string): Promise<{ tag: string; commit: string }> {
  log.debug(`looking for last stable tag for scope: ${scope}`)

  const stablePattern = new RegExp(`^${escapeRegExp(scope)}@[0-9]+\\.[0-9]+\\.[0-9]+$`)
  const list = (...extra: string[]) => exec(["git", "tag", "--list", `${scope}@*`, ...extra], { cwd })

  const latestTag = highestStable(await list("--merged", "HEAD"), stablePattern)
    ?? highestStable(await list(), stablePattern)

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
