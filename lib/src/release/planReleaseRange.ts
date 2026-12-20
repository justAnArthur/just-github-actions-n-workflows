import { SEMVER } from "../version/calculate-semver"
import { readCommitRange } from "./commits"
import { detectUnitBumps } from "./detect"
import { loadReleaseContext } from "./strategies"

export type PlannedLevel = "patch" | "minor" | "major"

// what a push of `base..head` would release: one entry per unit the bump would release
// (cascaded dependents are not part of it), with the unit's member names and its level, sorted by unit name
export type RangePlan = { unit: string; members: string[]; level: PlannedLevel }[]

const LEVEL_NAMES: Record<number, PlannedLevel> = { [SEMVER.PATCH]: "patch", [SEMVER.MINOR]: "minor", [SEMVER.MAJOR]: "major" }

// reads the commits with the code the bump reads them with (detectUnitBumps)
export async function planReleaseRange(base: string, head: string, dir: string): Promise<RangePlan> {
  const ctx = await loadReleaseContext(dir)
  const commits = await readCommitRange(`${base}..${head}`, ctx.rootDir)
  const { bumps } = detectUnitBumps(commits, ctx.manifests, ctx.units, {
    rootDir: ctx.rootDir,
    pathDetection: ctx.settings.release?.path_detection
  })
  return [...bumps]
    .map(([unit, level]) => ({ unit: unit.name, members: unit.members.map((m) => m.name), level: LEVEL_NAMES[level] }))
    .sort((a, b) => a.unit.localeCompare(b.unit))
}
