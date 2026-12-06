import type { CommitItem } from "../git/conventional-commit-parser"
import type { ParsedVersion } from "./parse-semver"
import { compareSemver } from "./compare-semver"
import { formatSemver, parseSemver } from "./parse-semver"

export type { ParsedVersion }

export const SEMVER = {
  PATCH: 0,
  MINOR: 1,
  MAJOR: 2
} as const

export type SEMVER = (typeof SEMVER)[keyof typeof SEMVER] | number;

// used to detect the channel from an existing prerelease identifier.

export const PRERELEASE_CHANNELS = [
  "alpha",
  "beta",
  "rc",
  "canary"
] as const

// maps each conventional commit type to its default bump level.
// breaking items go through commitItemSemver instead.

export const CONVENTIONAL_TO_SEMVER: Record<string, SEMVER> = {
  fix: SEMVER.PATCH,
  feat: SEMVER.MINOR,
  chore: SEMVER.PATCH,
  docs: SEMVER.PATCH,
  style: SEMVER.PATCH,
  refactor: SEMVER.PATCH,
  perf: SEMVER.MINOR,
  test: SEMVER.PATCH,
  build: SEMVER.PATCH,
  ci: SEMVER.PATCH,
  revert: SEMVER.PATCH,
  "BREAKING-CHANGE": SEMVER.MAJOR
}

// a breaking item ("!" or a BREAKING CHANGE footer) is major whatever its type,
// on 0.x too, so 0.4.3 goes to 1.0.0. undefined for a type that bumps nothing.
export function commitItemSemver(item: Pick<CommitItem, "type" | "breaking">): SEMVER | undefined {
  return item.breaking ? SEMVER.MAJOR : CONVENTIONAL_TO_SEMVER[item.type]
}

// --- prerelease increment ---
// bumps the numeric suffix of a prerelease identifier for the given
// channel.  e.g. `beta.3` → `beta.4`,  `null` → `<channel>.0`.
// when the existing label doesn't match the requested channel the
// counter resets to 0.

function incrementPrerelease(
  prerelease: string | null,
  channel: string = "canary"
): string {
  if (!prerelease) return `${channel}.0`

  const parts = prerelease.split(".")
  if (parts[0] !== channel) return `${channel}.0`

  const lastNumIndex =
    parts
      .map((p, i) => (/^\d+$/.test(p) ? i : -1))
      .filter((i) => i >= 0)
      .pop() ?? -1

  if (lastNumIndex === -1) {
    parts.push("1")
  } else {
    parts[lastNumIndex] = String(Number(parts[lastNumIndex]) + 1)
  }

  return parts.join(".")
}

export function detectChannel(prerelease: string | null): string | null {
  if (!prerelease) return null
  const label = prerelease.split(".")[0]
  return label && /^[a-zA-Z]+$/.test(label) ? label : null
}

// --- bump strategies ---

// with a bump level, the prerelease leads to a version above the last release:
// a stable 1.2.3 goes to 1.2.4-<channel>.0 (patch) or 1.3.0-<channel>.0 (minor),
// and a prerelease whose core is too low for the level is raised
// (1.2.4-canary.2 + feat -> 1.3.0-canary.0). without a level only the counter moves.
function bumpPrerelease(
  version: ParsedVersion,
  channel: string = "canary",
  semver?: SEMVER
) {
  if (semver !== undefined) {
    const raise = !version.prerelease
      || coreTooLow(version, semver)
    if (raise) {
      bumpStable(version, semver)
      version.prerelease = `${channel}.0`
      return
    }
  }
  version.prerelease = incrementPrerelease(version.prerelease, channel)
}

// a prerelease's core that is already high enough for the level is the release itself:
// 1.0.0-rc.30 + feat promotes to 1.0.0, and 1.2.4-canary.2 + feat to 1.3.0
function coreTooLow(version: ParsedVersion, semver: SEMVER | undefined): boolean {
  return (semver === SEMVER.MINOR && version.patch !== 0)
    || (semver === SEMVER.MAJOR && (version.minor !== 0 || version.patch !== 0))
}

function bumpStable(version: ParsedVersion, semver: SEMVER | undefined) {
  const promoting = version.prerelease !== null
  version.prerelease = null
  version.build = null
  if (promoting && !coreTooLow(version, semver)) return

  switch (semver) {
    case SEMVER.PATCH:
      version.patch += 1
      break
    case SEMVER.MINOR:
      version.minor += 1
      version.patch = 0
      break
    case SEMVER.MAJOR:
      version.major += 1
      version.minor = 0
      version.patch = 0
      break
  }
}

// calculates the next version from a version string.
//
// `channel` accepts:
//   - `"stable"` — strip prerelease, bump core version
//   - any other string (`"canary"`, `"beta"`, `"alpha"`, `"rc"`, …)
//       — bump the prerelease counter for that channel; with `semver`, first
//         raise the core version so it is above the last release (see bumpPrerelease)
//   - `undefined` — auto-detect from the current version's prerelease
//       identifier; falls back to a stable bump when there is none.
//
// `lastStable`, the newest stable release, keeps a promotion above it: a prerelease
// whose core was already released (1.7.1-canary.0 after 1.7.1) promotes from that
// release instead (1.7.2 for a fix).

export function calculateNextSemver(
  currentVersion: string,
  semver: SEMVER | undefined,
  channel?: string,
  opts: { lastStable?: string } = {}
): string {
  const parsed = parseSemver(currentVersion)
  if (!parsed) throw new Error(`invalid semver version: ${currentVersion}`)

  if (channel === "stable") {
    const last = opts.lastStable ? parseSemver(opts.lastStable) : null
    const fromPrerelease = parsed.prerelease !== null
    bumpStable(parsed, semver)
    if (fromPrerelease && last && compareSemver(parsed, last) <= 0) {
      last.prefixV = parsed.prefixV
      bumpStable(last, semver ?? SEMVER.PATCH)
      return formatSemver(last)
    }
  } else if (channel) {
    bumpPrerelease(parsed, channel, semver)
  } else {
    // auto-detect channel from the current version
    if (parsed.prerelease) {
      const detected = detectChannel(parsed.prerelease) ?? "canary"
      bumpPrerelease(parsed, detected)
    } else {
      bumpStable(parsed, semver)
    }
  }

  return formatSemver(parsed)
}
