// devDependencies never reach an install, so they stay as written
const DEP_FIELDS = ["dependencies", "peerDependencies", "optionalDependencies"] as const

export type WorkspaceIndex = { versions: Map<string, string>; unversioned: Set<string>; duplicates: Set<string> }

// name → version of the workspace's versioned packages; a name that appears twice among
// them is ambiguous and a package with no version has nothing to pin: both are remembered
// and fail only a dependency that needs them
export function indexWorkspace(manifests: { name?: string; version?: string }[]): WorkspaceIndex {
  const versions = new Map<string, string>()
  const unversioned = new Set<string>()
  const duplicates = new Set<string>()
  for (const m of manifests) {
    if (!m.name) continue
    if (!m.version) {
      unversioned.add(m.name)
      continue
    }
    if (versions.has(m.name)) duplicates.add(m.name)
    versions.set(m.name, m.version)
  }
  return { versions, unversioned, duplicates }
}

// map the range of a `workspace:` spec onto a concrete one using the sibling version.
//   * → 1.2.3     ^ → ^1.2.3     ~ → ~1.2.3     <range> → <range> (kept verbatim)
function resolveRange(range: string, version: string): string {
  if (range === "" || range === "*") return version
  if (range === "^") return `^${version}`
  if (range === "~") return `~${version}`
  return range
}

// `workspace:<target>@<range>` names the sibling package behind an alias key; the
// scope's leading "@" is never the separator
function splitAlias(rest: string): { target: string; range: string } | undefined {
  const at = rest.lastIndexOf("@")
  if (at <= 0) return undefined
  return { target: rest.slice(0, at), range: rest.slice(at + 1) }
}

// rewrites every `workspace:` dependency of a manifest in place and returns one line per
// rewrite; a dependency whose sibling has no version, or isn't in the workspace, throws, since publishing the
// spec as it is would put an unresolvable `workspace:` range on the registry
export function pinWorkspaceDeps(pkg: Record<string, any>, { versions, unversioned, duplicates }: WorkspaceIndex): string[] {
  const rewrites: string[] = []
  for (const field of DEP_FIELDS) {
    const deps = pkg[field]
    if (!deps || typeof deps !== "object") continue

    for (const [name, spec] of Object.entries(deps as Record<string, string>)) {
      if (typeof spec !== "string" || !spec.startsWith("workspace:")) continue

      const rest = spec.slice("workspace:".length)
      const alias = splitAlias(rest)
      const target = alias?.target ?? name
      if (duplicates.has(target)) throw new Error(`${field}: ${name} is "${spec}" but more than one workspace package is named ${target}`)
      const version = versions.get(target)
      if (!version) {
        const why = unversioned.has(target) ? `${target} has no version` : `no workspace package named ${target} was found`
        throw new Error(`${field}: ${name} is "${spec}" but ${why}`)
      }

      const range = resolveRange(alias ? alias.range : rest, version)
      const resolved = alias ? `npm:${target}@${range}` : range
      deps[name] = resolved
      rewrites.push(`${field}: ${name} ${spec} → ${resolved}`)
    }
  }
  return rewrites
}
