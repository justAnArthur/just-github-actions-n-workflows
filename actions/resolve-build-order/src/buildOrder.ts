import { parseWorkspaceSpec } from "@justanarthur/just-github-actions-n-workflows-lib/manifests/workspace-spec"

// every kind: bun links them all, so a build can import any of them
const DEP_FIELDS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"] as const

export type WorkspacePackage = {
  dir: string
  manifest: { name?: string; scripts?: { build?: string } } & Partial<Record<(typeof DEP_FIELDS)[number], Record<string, string>>>
}

// the packages to build for `target`, its workspace dependencies first. `bun run --filter
// '<name>^...'` selects the same set, but orders two of them only when one names the other
// directly, not through a package without a build script
export function buildOrder(packages: WorkspacePackage[], target: WorkspacePackage): WorkspacePackage[] {
  const dependenciesOf = (pkg: WorkspacePackage) =>
    DEP_FIELDS.flatMap((field) => Object.entries(pkg.manifest[field] ?? {})).flatMap(([name, spec]) => {
      const wanted = parseWorkspaceSpec(name, spec)?.target
      if (!wanted) return []
      const found = packages.filter((p) => p.manifest.name === wanted)
      if (found.length !== 1) {
        const why = found.length === 0 ? "no workspace package has that name" : "more than one workspace package has that name"
        throw new Error(`${pkg.manifest.name} depends on ${wanted} (${spec}) but ${why}`)
      }
      return found
    })

  // post-order: a package comes after everything it reaches
  const seen = new Set<WorkspacePackage>()
  const order: WorkspacePackage[] = []
  const visit = (pkg: WorkspacePackage) => {
    if (seen.has(pkg)) return
    seen.add(pkg)
    dependenciesOf(pkg).forEach(visit)
    order.push(pkg)
  }
  visit(target)

  const builds = order.filter((p) => p.manifest.scripts?.build)

  // a cycle between two built packages has no dependencies-first order
  builds.forEach((pkg, i) => {
    const reached = new Set([pkg])
    for (const p of reached) dependenciesOf(p).forEach((d) => reached.add(d))
    const later = builds.slice(i + 1).find((p) => reached.has(p))
    if (later) throw new Error(`no build order: ${pkg.manifest.name} and ${later.manifest.name} depend on each other`)
  })

  return builds
}
