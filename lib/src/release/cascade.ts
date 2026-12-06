import * as fs from "node:fs/promises"
import * as path from "node:path"
import { getAdapters, type ManifestDependency } from "../manifests/registry"
import { SEMVER } from "../version/calculate-semver"
import { planUnitRelease, type PlannedRelease } from "./plan"
import { unitOf, type LocatedManifest, type ReleaseUnit } from "./units"

export type DependencyUpdate<M extends LocatedManifest = LocatedManifest> = {
  manifest: M;
  dependency: string;
  range: string;
}

const ecosystem = (m: LocatedManifest) => path.basename(m.path)
const depName = (m: LocatedManifest) => m.packageName ?? m.name

// whether a range as written in the manifest admits the version. `workspace:*`, `^` and
// `~` follow the workspace and are pinned at publish (pin-workspace-versions).
export function rangeAdmits(range: string, version: string, kind: string): boolean {
  let r = range.trim()
  if (r.startsWith("workspace:")) {
    r = r.slice("workspace:".length)
    if (r === "*" || r === "^" || r === "~" || r === "") return true
  }
  // a dist-tag, file:, link:, git or npm: alias is not a version range
  if (r === "*" || !/\d/.test(r) || /^[a-z][a-z+]*:/i.test(r)) return true
  // a cargo requirement without an operator is a caret one; "," is npm's " "
  if (kind === "Cargo.toml") {
    r = r.split(",").map((p) => p.trim()).map((p) => (/^\d/.test(p) ? `^${p}` : p)).join(" ")
  }
  return Bun.semver.satisfies(version, r)
}

// the range for the new version, written the way the old one was: its workspace: prefix
// and operator stay (^0.1.0 -> ^0.2.0, workspace:~1.2.0 -> workspace:~1.3.0, cargo
// "0.1" -> "0.2.0"); a compound range becomes a caret one
export function rewriteRange(range: string, version: string, kind: string): string {
  const m = range.trim().match(/^(workspace:)?(\^|~|>=|=)?\s*(v?\d+(?:\.\d+){0,2}(?:-[0-9A-Za-z.-]+)?)$/)
  if (!m) return kind === "Cargo.toml" ? version : `^${version}`
  return `${m[1] ?? ""}${m[2] ?? ""}${version}`
}

// releasing a package makes its dependents in the repo (npm dependencies, cargo
// dependencies with a version) need a release too when their range no longer admits
// the new version: they are bumped at patch, with the range rewritten. it repeats for
// the dependents of those, until nothing changes.
export function planCascade<M extends LocatedManifest>(
  plan: PlannedRelease<M>[],
  units: ReleaseUnit<M>[],
  dependenciesOf: Map<M, ManifestDependency[]>,
  channel: string | undefined,
  lastStable: Map<ReleaseUnit<M>, string> = new Map()
): { plan: PlannedRelease<M>[]; updates: DependencyUpdate<M>[] } {
  const out = [...plan]
  const updates: DependencyUpdate<M>[] = []
  const deps = new Map([...dependenciesOf].map(([m, d]) => [m, d.map((x) => ({ ...x }))]))
  const planned = (unit: ReleaseUnit<M>) => out.find((p) => p.unit === unit)

  for (let changed = true; changed;) {
    changed = false
    // the released version of each package, by ecosystem and dependency name
    const released = new Map<string, string>()
    for (const p of out) for (const m of p.unit.members) released.set(`${ecosystem(m)}:${depName(m)}`, p.version)

    for (const [manifest, list] of deps) {
      const unit = unitOf(units, manifest)
      if (!unit) continue
      for (const dep of list) {
        const version = released.get(`${ecosystem(manifest)}:${dep.name}`)
        if (!version || dep.name === depName(manifest)) continue
        if (rangeAdmits(dep.range, version, ecosystem(manifest))) continue
        const range = rewriteRange(dep.range, version, ecosystem(manifest))
        const existing = updates.find((u) => u.manifest === manifest && u.dependency === dep.name)
        if (existing) existing.range = range
        else updates.push({ manifest, dependency: dep.name, range })
        dep.range = range
        if (!planned(unit)) {
          out.push(planUnitRelease(unit, SEMVER.PATCH, channel, ["cascade"], { lastStable: lastStable.get(unit) }))
          changed = true
        }
      }
    }
  }

  return { plan: out, updates }
}

// reads the dependencies of every versioned manifest whose adapter can list them
export async function readDependencies<M extends LocatedManifest>(manifests: M[]): Promise<Map<M, ManifestDependency[]>> {
  const out = new Map<M, ManifestDependency[]>()
  for (const m of manifests) {
    if (!m.version) continue
    const adapter = getAdapters().find((a) => a.fileName === ecosystem(m))
    if (!adapter?.listDependencies) continue
    out.set(m, adapter.listDependencies(await fs.readFile(m.path, "utf-8")))
  }
  return out
}

export async function writeDependencyUpdates(updates: DependencyUpdate[]): Promise<void> {
  for (const u of updates) {
    const adapter = getAdapters().find((a) => a.fileName === ecosystem(u.manifest))
    if (!adapter?.setDependencyRange) continue
    const content = await fs.readFile(u.manifest.path, "utf-8")
    const updated = adapter.setDependencyRange(content, u.dependency, u.range)
    if (updated !== content) await fs.writeFile(u.manifest.path, updated, "utf-8")
  }
}
