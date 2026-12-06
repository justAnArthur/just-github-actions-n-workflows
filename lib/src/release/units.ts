import * as path from "node:path"
import type { Manifest } from "../manifests/registry"
import { compareSemver } from "../version/compare-semver"
import { parseSemver } from "../version/parse-semver"

export type LocatedManifest = Manifest & { path: string }

// what is versioned and released as one: a linked group (release.groups) or a single
// manifest. every member of a unit always has the unit's version.
export type ReleaseUnit<M extends LocatedManifest = LocatedManifest> = {
  name: string;
  group: string | undefined;
  members: M[];
}

const toPosix = (p: string) => p.split(path.sep).join("/")

// the manifest's folder relative to the repo root, "" for the root itself
export function manifestDir(manifest: LocatedManifest, rootDir: string): string {
  const rel = toPosix(path.relative(rootDir, path.dirname(manifest.path)))
  return rel === "." ? "" : rel
}

function normalizeEntry(entry: string): string {
  return toPosix(entry).replace(/^\.\//, "").replace(/\/+$/, "").replace(/^\.$/, "")
}

// a group entry names a manifest by folder, by the manifest file's path, or by name
function matchesEntry(manifest: LocatedManifest, entry: string, rootDir: string): boolean {
  const e = normalizeEntry(entry)
  const dir = manifestDir(manifest, rootDir)
  const file = toPosix(path.relative(rootDir, manifest.path))
  return dir === e || file === e || manifest.name === entry
}

// one unit per group and one per manifest outside every group; unversioned manifests
// (no version field) are never released and stay out
export function buildUnits<M extends LocatedManifest>(
  manifests: M[],
  groups: Record<string, string[]> = {},
  rootDir: string
): ReleaseUnit<M>[] {
  const versioned = manifests.filter((m) => m.version)
  const groupOf = new Map<M, string>()
  const units: ReleaseUnit<M>[] = []

  for (const [group, entries] of Object.entries(groups)) {
    const members: M[] = []
    for (const entry of entries) {
      const found = versioned.filter((m) => matchesEntry(m, entry, rootDir))
      if (found.length === 0) {
        throw new Error(`release.groups.${group}: "${entry}" matches no versioned manifest`)
      }
      for (const m of found) {
        const other = groupOf.get(m)
        if (other && other !== group) {
          throw new Error(`${m.name} is in two release groups: ${other} and ${group}`)
        }
        if (!members.includes(m)) members.push(m)
        groupOf.set(m, group)
      }
    }
    units.push({ name: group, group, members })
  }

  for (const m of versioned) {
    if (!groupOf.has(m)) units.push({ name: m.name, group: undefined, members: [m] })
  }

  return units
}

export function unitOf<M extends LocatedManifest>(units: ReleaseUnit<M>[], manifest: M): ReleaseUnit<M> | undefined {
  return units.find((u) => u.members.includes(manifest))
}

// the highest member version: a group whose members drifted apart (0.7.0 and 0.1.0)
// is released from 0.7.0, and the next release brings every member to one version
export function unitVersion(unit: ReleaseUnit): string {
  let best = unit.members[0].version
  for (const m of unit.members.slice(1)) {
    const a = parseSemver(m.version)
    const b = parseSemver(best)
    if (a && (!b || compareSemver(a, b) > 0)) best = m.version
  }
  return best
}
