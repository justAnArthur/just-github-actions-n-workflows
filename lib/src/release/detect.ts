import { parseCommitMessage } from "../git/conventional-commit-parser"
import { findManifestsByScope } from "../manifests/discovery"
import type { PathDetection } from "../settings"
import { commitItemSemver, SEMVER } from "../version/calculate-semver"
import { collectPushBumps, isSkipBump } from "../version/push-bumps"
import type { CommitRecord } from "./commits"
import { manifestDir, unitOf, type LocatedManifest, type ReleaseUnit } from "./units"

export type DetectReason = "scope" | "path"

export type UnitBumps<M extends LocatedManifest> = {
  /** highest bump level per unit */
  bumps: Map<ReleaseUnit<M>, number>;
  /** how each unit was found: by a commit scope, a changed path, or both */
  reasons: Map<ReleaseUnit<M>, Set<DetectReason>>;
  /** manifests named by a scope that have no version and are never released */
  unversioned: M[];
}

// the manifest whose folder is the deepest one holding the file
export function ownerOf<M extends LocatedManifest>(file: string, manifests: M[], rootDir: string): M | undefined {
  let best: M | undefined
  let bestDepth = -1
  for (const m of manifests) {
    const dir = manifestDir(m, rootDir)
    if (dir !== "" && file !== dir && !file.startsWith(`${dir}/`)) continue
    const depth = dir === "" ? 0 : dir.split("/").length
    if (depth > bestDepth) {
      best = m
      bestDepth = depth
    }
  }
  return best
}

// the level a changed path gives its unit: the commit's type when it names no other known
// package (`feat: …` or `feat(typo): …`), else patch. a change is never lost.
function pathLevel(message: string, manifests: LocatedManifest[]): number {
  const items = parseCommitMessage(message).items
  const unnamed = items.filter((i) => i.scopes.every((s) => findManifestsByScope(manifests, s).length === 0))
  let level = -1
  for (const item of unnamed) level = Math.max(level, commitItemSemver(item) ?? -1)
  return level === -1 ? SEMVER.PATCH : level
}

function eligible(unit: ReleaseUnit, mode: PathDetection): boolean {
  return mode === "all" || (mode === "groups" && unit.group !== undefined)
}

// which units the commits release, and at which level. a scope bumps the units of the
// manifests it names (as before); with path detection, a commit that changes files under
// a unit's member also bumps it, scope or not. [skip bump] commits count for nothing.
export function detectUnitBumps<M extends LocatedManifest>(
  commits: CommitRecord[],
  manifests: M[],
  units: ReleaseUnit<M>[],
  opts: { rootDir: string; pathDetection?: PathDetection }
): UnitBumps<M> {
  const mode = opts.pathDetection ?? "groups"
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

  if (mode !== "off") {
    for (const commit of commits) {
      if (isSkipBump(commit.message)) continue
      const touched = new Set<ReleaseUnit<M>>()
      for (const file of commit.files) {
        const owner = ownerOf(file, manifests, opts.rootDir)
        const unit = owner && unitOf(units, owner)
        if (unit && eligible(unit, mode)) touched.add(unit)
      }
      if (touched.size === 0) continue
      const level = pathLevel(commit.message, manifests)
      for (const unit of touched) add(unit, level, "path")
    }
  }

  return { bumps, reasons, unversioned: scoped.unversioned }
}
