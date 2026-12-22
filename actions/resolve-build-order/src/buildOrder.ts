import { dependencyOrder } from "@justanarthur/just-github-actions-n-workflows-lib/dependency-order"
import npm from "@justanarthur/just-github-actions-n-workflows-lib/manifests/adapters/npm"
import type { WorkspacePackage } from "@justanarthur/just-github-actions-n-workflows-lib/manifests/workspace-packages"
import { parseWorkspaceSpec } from "@justanarthur/just-github-actions-n-workflows-lib/manifests/workspace-spec"

// the packages to build for `target`, its workspace dependencies first. not
// `bun run --filter '<name>^...'`: it leaves out a `workspace:` alias and a peerDependencies
// sibling, takes one declared by version, and doesn't order two packages linked through one
// without a build script
export function buildOrder(packages: WorkspacePackage[], target: WorkspacePackage): WorkspacePackage[] {
  const named = (from: WorkspacePackage, wanted: string, spec: string) => {
    const found = packages.filter((p) => p.pkg.name === wanted)
    if (found.length === 1) return found[0]!
    const why = found.length === 0 ? "no workspace package has that name" : "more than one workspace package has that name"
    throw new Error(`${from.pkg.name} depends on ${wanted} (${spec}) but ${why}`)
  }

  const declared = (from: WorkspacePackage) =>
    npm.listDependencies!(from.content).flatMap(({ name, range, dev }) => {
      const wanted = parseWorkspaceSpec(name, range)?.target
      return wanted ? [{ to: named(from, wanted, range), dev }] : []
    })

  const reaches = (from: WorkspacePackage, to: WorkspacePackage) =>
    dependencyOrder(from, (p) => declared(p).map((d) => d.to)).includes(to)

  // a devDependency that itself depends on the package can't be needed to build it
  const neededBy = (from: WorkspacePackage) => {
    const all = declared(from)
    const runtime = new Set(all.filter((d) => !d.dev).map((d) => d.to))
    return all.map((d) => d.to).filter((to) => runtime.has(to) || !reaches(to, from))
  }

  const builds = dependencyOrder(target, neededBy).filter((p) => p.pkg.scripts?.build)

  // two built packages that reach each other have no dependencies-first order
  builds.forEach((p, i) => {
    const reached = dependencyOrder(p, neededBy)
    const later = builds.slice(i + 1).find((other) => reached.includes(other))
    if (later) throw new Error(`no build order: ${p.pkg.name} and ${later.pkg.name} depend on each other`)
  })

  return builds
}
