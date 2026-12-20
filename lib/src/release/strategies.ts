import { realpath } from "node:fs/promises"
import { exec } from "../exec"
import { findLastStable } from "../git/get-commits-from-the-last-stable"
import { versionFromTag } from "../git/tag-utils"
import { assertRetainedImagesExist } from "../ghcr/delete-canary-images"
import { log } from "../github"
import { findManifests, findManifestsByScope } from "../manifests/discovery"
import { loadSettings, type Settings } from "../settings"
import { calculateNextSemver, SEMVER } from "../version/calculate-semver"
import { compareSemver } from "../version/compare-semver"
import { parseSemver } from "../version/parse-semver"
import { readCommitRange, type CommitRecord } from "./commits"
import { planCascade, readDependencies, type DependencyUpdate } from "./cascade"
import { detectUnitBumps, type UnitBumps } from "./detect"
import { planUnitRelease, type PlannedRelease, type ReleaseReason } from "./plan"
import { buildUnits, unitOf, type LocatedManifest, type ReleaseUnit } from "./units"

export type ReleaseContext<M extends LocatedManifest = LocatedManifest> = {
  rootDir: string;
  manifests: M[];
  units: ReleaseUnit<M>[];
  settings: Settings;
}

async function gitRoot(dir: string): Promise<string> {
  try {
    return (await exec(["git", "rev-parse", "--show-toplevel"], { cwd: dir })).trim() || dir
  } catch {
    return dir
  }
}

export async function loadReleaseContext(dir: string): Promise<ReleaseContext> {
  // git reports real paths (/private/var on macOS); manifest paths must match them
  const realDir = await realpath(dir)
  const rootDir = await gitRoot(realDir)
  const manifests = await findManifests<LocatedManifest>(realDir)
  const settings = await loadSettings(dir)
  assertRetainedImagesExist(settings.release?.retain, manifests.map((m) => m.name))
  let units: ReleaseUnit[]
  try {
    units = buildUnits(manifests, settings.release?.groups, rootDir)
  } catch (err) {
    throw new Error(`${(err as Error).message}${await uncheckedSubmoduleHint(rootDir, settings.release?.groups)}`)
  }
  return { rootDir, manifests, units, settings }
}

// a group entry that is a git submodule nobody checked out has no manifest to find
async function uncheckedSubmoduleHint(rootDir: string, groups: Record<string, string[]> = {}): Promise<string> {
  for (const entry of Object.values(groups).flat()) {
    const staged = await exec(["git", "ls-files", "-s", "--", entry.replace(/\/+$/, "")], { cwd: rootDir }).catch(() => "")
    if (staged.startsWith("160000")) {
      return `. ${entry} is a git submodule: check it out first (bump-version.yml does with the SWIFT_MIRROR_TOKEN or SWIFT_MIRROR_DEPLOY_KEY secret)`
    }
  }
  return ""
}

// the units of the named manifests (by name, short name or alias) or groups
export function unitsByNames<M extends LocatedManifest>(ctx: ReleaseContext<M>, names: string[]): ReleaseUnit<M>[] {
  const out: ReleaseUnit<M>[] = []
  for (const name of names) {
    const byGroup = ctx.units.filter((u) => u.group === name)
    const named = findManifestsByScope(ctx.manifests, name)
    const byManifest = named
      .map((m) => unitOf(ctx.units, m))
      .filter((u): u is ReleaseUnit<M> => u !== undefined)
    const found = [...byGroup, ...byManifest]
    if (found.length === 0 && named.length > 0) {
      log.info(`${name}: no version field, skipping`)
      continue
    }
    if (found.length === 0) throw new Error(`manifest or group "${name}" not found`)
    for (const u of found) if (!out.includes(u)) out.push(u)
  }
  return out
}

// --- cascade: dependents whose range no longer admits a new version ---

export async function withCascade<M extends LocatedManifest>(
  ctx: ReleaseContext<M>,
  plan: PlannedRelease<M>[],
  channel: string | undefined
): Promise<{ plan: PlannedRelease<M>[]; updates: DependencyUpdate<M>[] }> {
  if (plan.length === 0) return { plan, updates: [] }
  // a promotion keeps a cascaded unit above its last stable release, like any other
  const lastStable = new Map<ReleaseUnit<M>, string>()
  if (channel === "stable") {
    for (const unit of ctx.units) {
      const found = await unitLastStable(unit, ctx.rootDir)
      if (found.version) lastStable.set(unit, found.version)
    }
  }
  return planCascade(plan, ctx.units, await readDependencies(ctx.manifests), channel, lastStable)
}

// --- push: the pushed commits decide ---

// the units the commits release in this repo: its manifests, groups and path detection setting
export function detectInContext<M extends LocatedManifest>(ctx: ReleaseContext<M>, commits: CommitRecord[]): UnitBumps<M> {
  return detectUnitBumps(commits, ctx.manifests, ctx.units, {
    rootDir: ctx.rootDir,
    pathDetection: ctx.settings.release?.path_detection
  })
}

export function planPush<M extends LocatedManifest>(
  ctx: ReleaseContext<M>,
  commits: CommitRecord[],
  channel: string | undefined
): { plan: PlannedRelease<M>[]; unversioned: M[] } {
  const { bumps, reasons, unversioned } = detectInContext(ctx, commits)
  const plan = [...bumps].map(([unit, level]) =>
    planUnitRelease(unit, level, channel, [...(reasons.get(unit) ?? [])] as ReleaseReason[]))
  return { plan, unversioned }
}

// --- manual dispatch: the given level and channel ---

export function planManual<M extends LocatedManifest>(
  units: ReleaseUnit<M>[],
  level: number | undefined,
  channel: string | undefined,
  lastStable: Map<ReleaseUnit<M>, string> = new Map()
): PlannedRelease<M>[] {
  return units.map((unit) => planUnitRelease(unit, level, channel, ["manual"], { lastStable: lastStable.get(unit) }))
}

// --- stable promotion: the commits since the unit's last stable release decide ---

// the newest stable tag among the unit's members
export async function unitLastStable(unit: ReleaseUnit, cwd?: string): Promise<{ tag: string; commit: string; version?: string }> {
  let best: { tag: string; commit: string; version?: string } = { tag: "", commit: "" }
  for (const member of unit.members) {
    const found = await findLastStable(member, cwd)
    if (!found.tag) continue
    const version = versionFromTag(found.tag)
    const a = parseSemver(version)
    const b = best.version ? parseSemver(best.version) : null
    if (a && (!b || compareSemver(a, b) > 0)) best = { ...found, version }
  }
  return best
}

export async function planStable<M extends LocatedManifest>(
  ctx: ReleaseContext<M>,
  units: ReleaseUnit<M>[]
): Promise<PlannedRelease<M>[]> {
  const plan: PlannedRelease<M>[] = []
  for (const unit of units) {
    const last = await unitLastStable(unit, ctx.rootDir)
    if (!last.commit) log.info(`${unit.name}: never released as stable, reading its whole history`)
    const commits = await readCommitRange(last.commit ? `${last.commit}..HEAD` : "HEAD", ctx.rootDir)
    const { bumps, reasons } = detectInContext(ctx, commits)
    const level = bumps.get(unit)
    if (level === undefined) {
      log.info(`${unit.name}: no version bump needed (${commits.length} commit(s) since last stable)`)
      continue
    }
    plan.push(planUnitRelease(unit, level, "stable", ["stable", ...(reasons.get(unit) ?? [])] as ReleaseReason[], {
      lastStable: last.version
    }))
  }
  return plan
}

// after a stable release, every released unit moves on to the next patch's prerelease
export function planPrereleaseAfterStable<M extends LocatedManifest>(
  stable: PlannedRelease<M>[],
  channel: string
): PlannedRelease<M>[] {
  return stable.map((p) => ({
    unit: p.unit,
    from: p.version,
    version: calculateNextSemver(p.version, SEMVER.PATCH, channel),
    reasons: p.reasons
  }))
}
