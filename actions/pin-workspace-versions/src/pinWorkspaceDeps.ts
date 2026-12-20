const DEP_FIELDS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"] as const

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
// rewrite; a dependency whose sibling isn't among `versions` throws, since publishing the
// spec as it is would put an unresolvable `workspace:` range on the registry
export function pinWorkspaceDeps(pkg: Record<string, any>, versions: Map<string, string>): string[] {
  const rewrites: string[] = []
  for (const field of DEP_FIELDS) {
    const deps = pkg[field]
    if (!deps || typeof deps !== "object") continue

    for (const [name, spec] of Object.entries(deps as Record<string, string>)) {
      if (typeof spec !== "string" || !spec.startsWith("workspace:")) continue

      const rest = spec.slice("workspace:".length)
      const alias = splitAlias(rest)
      const target = alias?.target ?? name
      const version = versions.get(target)
      if (!version) throw new Error(`${field}: ${name} is "${spec}" but no workspace package named ${target} was found`)

      const range = resolveRange(alias ? alias.range : rest, version)
      const resolved = alias ? `npm:${target}@${range}` : range
      deps[name] = resolved
      rewrites.push(`${field}: ${name} ${spec} → ${resolved}`)
    }
  }
  return rewrites
}
