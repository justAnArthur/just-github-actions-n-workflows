import { dependencyOrder } from "@justanarthur/just-github-actions-n-workflows-lib/dependency-order"
import npm from "@justanarthur/just-github-actions-n-workflows-lib/manifests/adapters/npm"
import type { WorkspacePackage } from "@justanarthur/just-github-actions-n-workflows-lib/manifests/workspace-packages"
import { parseWorkspaceSpec } from "@justanarthur/just-github-actions-n-workflows-lib/manifests/workspace-spec"

// the `workspace:` dependencies a package declares, in any dependency field
export const workspaceDependencies = (pkg: WorkspacePackage) =>
  npm.listDependencies!(pkg.content).flatMap(({ name, range, dev }) => {
    const wanted = parseWorkspaceSpec(name, range)?.target
    return wanted ? [{ wanted, range, dev }] : []
  })

// the packages to build for `target`, its workspace dependencies first. not
// `bun run --filter '<name>^...'`: it leaves out a `workspace:` alias and a peerDependencies
// sibling, takes one declared by version, and doesn't order two packages linked through one
// without a build script
export function buildOrder(packages: WorkspacePackage[], target: WorkspacePackage, log: (message: string) => void = () => {}): WorkspacePackage[] {
  const declared = (from: WorkspacePackage) =>
    workspaceDependencies(from).map(({ wanted, range, dev }) => {
      const found = packages.filter((p) => p.pkg.name === wanted)
      if (found.length === 1) return { to: found[0]!, dev }
      const why = found.length === 0 ? "no workspace package has that name" : "more than one workspace package has that name"
      throw new Error(`${from.pkg.name} depends on ${wanted} (${range}) but ${why}`)
    })

  // a devDependency that depends back is taken to be there for tests, not for the build:
  // building it first is impossible anyway
  const needed = new Map<WorkspacePackage, WorkspacePackage[]>()
  const neededBy = (from: WorkspacePackage) => {
    const known = needed.get(from)
    if (known) return known
    const all = declared(from)
    const runtime = new Set(all.filter((d) => !d.dev).map((d) => d.to))
    const to = all.map((d) => d.to).filter((to) => {
      if (runtime.has(to) || !dependencyOrder(to, (p) => declared(p).map((d) => d.to)).includes(from)) return true
      log(`not building ${to.pkg.name} for ${from.pkg.name}: it is a devDependency that depends back on ${from.pkg.name}`)
      return false
    })
    needed.set(from, to)
    return to
  }

  const builds = dependencyOrder(target, neededBy).filter((p) => p.pkg.scripts?.build)
  const before = new Map(builds.map((p) => {
    const reached = dependencyOrder(p, neededBy)
    return [p, builds.filter((other) => other !== p && reached.includes(other))]
  }))

  for (const [p, others] of before) {
    const back = others.find((other) => before.get(other)!.includes(p))
    if (back) throw new Error(`no build order: ${p.pkg.name} and ${back.pkg.name} depend on each other`)
  }

  // without such a pair, a package needs strictly more of the built ones than any it needs
  return builds.sort((a, b) => before.get(a)!.length - before.get(b)!.length)
}
