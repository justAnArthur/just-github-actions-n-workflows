import { parseSemver } from "../version/parse-semver"

export function versionFromTag(tag: string): string {
  const lastAt = tag.lastIndexOf("@")
  return lastAt > 0 ? tag.slice(lastAt + 1) : tag
}

export function moduleFromTag(tag: string): string {
  const lastAt = tag.lastIndexOf("@")
  return lastAt > 0 ? tag.slice(0, lastAt) : ""
}

export function cleanTagRef(ref: string): string {
  return ref
    .replace(/^refs\/tags\//, "")
    .replace(/^refs\/heads\//, "")
    .trim()
}

// the semver prerelease part, also of a version that isn't strict semver (e.g. "1.2-next.1")
function prereleaseOf(version: string): string | null {
  const parsed = parseSemver(version.replace(/^V/, "v"))
  if (parsed) return parsed.prerelease
  return version.replace(/\+.*$/, "").match(/^v?\d+(?:\.\d+)*-([0-9A-Za-z.-]+)$/)?.[1] ?? null
}

export function isPrerelease(version: string): boolean {
  return prereleaseOf(version) !== null
}

// any channel, not a fixed list: 1.0.0-next.3 is "next", 1.0.0-rc1 is "rc".
// a prerelease without a leading word (1.0.0-0.3) is "prerelease", never stable
export function prereleaseChannel(version: string): string | undefined {
  const pre = prereleaseOf(version)
  if (pre === null) return undefined
  return pre.match(/^[a-zA-Z]+/)?.[0].toLowerCase() ?? "prerelease"
}
