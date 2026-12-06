import { collectPushBumps } from "../version/push-bumps"
import type { CommitRecord } from "./commits"
import { unitOf, type LocatedManifest, type ReleaseUnit } from "./units"

export type DetectReason = "scope"

export type UnitBumps<M extends LocatedManifest> = {
  /** highest bump level per unit */
  bumps: Map<ReleaseUnit<M>, number>;
  /** how each unit was found */
  reasons: Map<ReleaseUnit<M>, Set<DetectReason>>;
  /** manifests named by a scope that have no version and are never released */
  unversioned: M[];
}

// which units the commits release, and at which level: a scope bumps the units of the
// manifests it names, so naming any member of a group bumps the whole group.
// [skip bump] commits count for nothing.
export function detectUnitBumps<M extends LocatedManifest>(
  commits: CommitRecord[],
  manifests: M[],
  units: ReleaseUnit<M>[],
  _opts: { rootDir: string }
): UnitBumps<M> {
  const bumps = new Map<ReleaseUnit<M>, number>()
  const reasons = new Map<ReleaseUnit<M>, Set<DetectReason>>()
  const add = (unit: ReleaseUnit<M>, level: number, reason: DetectReason) => {
    if ((bumps.get(unit) ?? -1) < level) bumps.set(unit, level)
    if (!reasons.has(unit)) reasons.set(unit, new Set())
    reasons.get(unit)!.add(reason)
  }

  const scoped = collectPushBumps(commits.map((c) => c.message), manifests)
  for (const [manifest, level] of scoped.bumps) {
    const unit = unitOf(units, manifest)
    if (unit) add(unit, level, "scope")
  }

  return { bumps, reasons, unversioned: scoped.unversioned }
}
