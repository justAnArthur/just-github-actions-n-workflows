import { commitAndPush } from "../git/commit-n-push"
import { commitTagAndPushAtomic, type TagSpec } from "../git/tag-n-push"
import { updateManifest } from "../manifests/discovery"
import { calculateNextSemver } from "../version/calculate-semver"
import { writeDependencyUpdates, type DependencyUpdate } from "./cascade"
import { releaseSubmodules, strandedReport } from "./submodules"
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

export class StrandedReleaseError extends Error {}

// writes every member's version; members in a git submodule are committed, tagged and
// pushed there first. then one bump commit (with the moved gitlinks) and every tag go out
// in one atomic push. when that push fails after a submodule push, the error says what
// was left on the submodule remotes (StrandedReleaseError); nothing is deleted there.
export async function applyRelease(
  plan: PlannedRelease[],
  opts: { dir: string; message: string; remote?: string; tag?: boolean; dependencyUpdates?: DependencyUpdate[]; rootDir?: string }
): Promise<TagSpec[]> {
  if (plan.length === 0) return []
  await writeVersions(plan)
  await writeDependencyUpdates(opts.dependencyUpdates ?? [])
  const submodules = opts.tag === false ? [] : await releaseSubmodules(plan, opts.rootDir ?? opts.dir, opts.message)
  if (opts.tag === false) {
    await commitAndPush(opts.dir, opts.message)
    return []
  }
  const tags = releaseTags(plan)
  try {
    await commitTagAndPushAtomic(opts.dir, opts.message, tags, opts.remote)
  } catch (err) {
    if (submodules.some((s) => !s.reused)) throw new StrandedReleaseError(strandedReport(submodules, err))
    throw err
  }
  return tags
}
