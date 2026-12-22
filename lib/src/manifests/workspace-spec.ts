// `workspace:<range>` names the sibling called like the dependency key; `workspace:<target>@<range>`
// (an alias) names another one. the scope's leading "@" is never the separator
export function parseWorkspaceSpec(name: string, spec: string): { target: string; range: string; alias: boolean } | undefined {
  if (!spec.startsWith("workspace:")) return undefined
  const rest = spec.slice("workspace:".length)
  const at = rest.lastIndexOf("@")
  if (at <= 0) return { target: name, range: rest, alias: false }
  return { target: rest.slice(0, at), range: rest.slice(at + 1), alias: true }
}
