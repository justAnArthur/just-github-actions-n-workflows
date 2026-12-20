import { SEMVER } from "../version/calculate-semver"
import { readCommitRange } from "./commits"
import { isSkipBump } from "../version/push-bumps"
import { detectInContext, loadReleaseContext } from "./strategies"

export type PlannedLevel = "patch" | "minor" | "major"

// what a push of `base..head` would release: one entry per unit the bump would release
// (cascaded dependents are not part of it), with the unit's member names and its level, sorted by unit name
export type RangePlan = { unit: string; members: string[]; level: PlannedLevel }[]

const LEVEL_NAMES: Record<number, PlannedLevel> = { [SEMVER.PATCH]: "patch", [SEMVER.MINOR]: "minor", [SEMVER.MAJOR]: "major" }

// the commit that merging a pull request will add to the push: its message is not the test
// merge commit's the checkout has, and the bump reads it with the rest
export function pullRequestMergeMessage(event: any): string | undefined {
  const pr = event?.pull_request
  if (!pr) return undefined
  return `Merge pull request #${pr.number} from ${pr.head.label}\n\n${pr.title}`
}

// reads the commits with the code the bump reads them with (detectInContext). `merge` is the
// message of the merge commit the push will carry on top of them; bump-version releases
// nothing from a push whose head commit says [skip bump]
export async function planReleaseRange(base: string, head: string, dir: string, merge?: string): Promise<RangePlan> {
  if (merge !== undefined && isSkipBump(merge)) return []
  const ctx = await loadReleaseContext(dir)
  const commits = await readCommitRange(`${base}..${head}`, ctx.rootDir)
  if (merge !== undefined) commits.unshift({ message: merge, files: [] })
  const { bumps } = detectInContext(ctx, commits)
  return [...bumps]
    .map(([unit, level]) => ({ unit: unit.name, members: unit.members.map((m) => m.name), level: LEVEL_NAMES[level] }))
    .sort((a, b) => a.unit.localeCompare(b.unit))
}
