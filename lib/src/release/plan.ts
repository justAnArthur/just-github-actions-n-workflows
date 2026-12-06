import { commitAndPush } from "../git/commit-n-push"
import { tagAndPushAll, type TagSpec } from "../git/tag-n-push"
import { updateManifest } from "../manifests/discovery"
import { calculateNextSemver } from "../version/calculate-semver"
import { writeDependencyUpdates, type DependencyUpdate } from "./cascade"
import { unitVersion, type LocatedManifest, type ReleaseUnit } from "./units"

export type ReleaseReason = "scope" | "path" | "cascade" | "manual" | "stable"

// one unit's release: every member goes to `version`
export type PlannedRelease<M extends LocatedManifest = LocatedManifest> = {
  unit: ReleaseUnit<M>;
  from: string;
  version: string;
  reasons: ReleaseReason[];
}

export function planUnitRelease<M extends LocatedManifest>(
  unit: ReleaseUnit<M>,
  level: number | undefined,
  channel: string | undefined,
  reasons: ReleaseReason[],
  opts: { lastStable?: string } = {}
): PlannedRelease<M> {
  const from = unitVersion(unit)
  return { unit, from, version: calculateNextSemver(from, level, channel, opts), reasons }
}

// one entry per member: the manifest and its new version
export function memberVersions<M extends LocatedManifest>(plan: PlannedRelease<M>[]): [M, string][] {
  return plan.flatMap((p) => p.unit.members.map((m): [M, string] => [m, p.version]))
}

// every member's `<name>@<version>` tag, annotated with its own deploy targets
export function releaseTags(plan: PlannedRelease[]): TagSpec[] {
  return memberVersions(plan).map(([m, version]) => ({
    name: `${m.name}@${version}`,
    annotation: { deployTargets: m.deployTargets ?? [] }
  }))
}

export async function writeVersions(plan: PlannedRelease[]): Promise<void> {
  for (const [manifest, version] of memberVersions(plan)) {
    await updateManifest(manifest.path, version)
  }
}

// writes every member's version, commits and pushes them, then pushes all tags at once
export async function applyRelease(
  plan: PlannedRelease[],
  opts: { dir: string; message: string; remote?: string; tag?: boolean; dependencyUpdates?: DependencyUpdate[] }
): Promise<TagSpec[]> {
  if (plan.length === 0) return []
  await writeVersions(plan)
  await writeDependencyUpdates(opts.dependencyUpdates ?? [])
  await commitAndPush(opts.dir, opts.message)
  if (opts.tag === false) return []
  const tags = releaseTags(plan)
  await tagAndPushAll(tags, opts.remote)
  return tags
}
