import { registerAdapter, type Manifest, type ManifestAdapter, type ManifestDependency } from "../registry"

const DEPENDENCY_FIELDS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]

const npmAdapter: ManifestAdapter = {
  fileName: "package.json",

  async parseManifest(fileContent: string): Promise<Manifest | null> {
    const pkg = JSON.parse(fileContent)
    // a nameless package.json (a workspace root) has nothing to tag
    if (!pkg.name) return null
    const props = pkg.properties ?? {}

    const scopeAliases = props.gitCommitScopeRelatedNames
      ? props.gitCommitScopeRelatedNames.split(",").map((s: string) => s.trim())
      : []

    const deployTargets: string[] = []
    if (pkg.private !== true) deployTargets.push("npm")
    if (props.DockerfilePath || props.dockerfilePath) deployTargets.push("docker")
    if (props.vercelProjectId) deployTargets.push("vercel")

    // allow explicit override via properties.deployTargets (comma-separated)
    const explicitTargets = props.deployTargets
      ? props.deployTargets.split(",").map((s: string) => s.trim()).filter(Boolean)
      : null

    return {
      name: pkg.name,
      version: pkg.version,
      priority: props.priority,
      dockerfilePath: props.DockerfilePath ?? props.dockerfilePath,
      dockerContext: props.dockerContext,
      scopeAliases,
      deployTargets: explicitTargets ?? deployTargets,
      gitCommitScopeRelatedNames: scopeAliases.length > 0 ? scopeAliases : undefined
    }
  },

  async setManifestVersion(fileContent: string, version: string): Promise<string> {
    const pkg = JSON.parse(fileContent)
    pkg.version = version
    // a final newline, as npm writes it; formatters reject the file without one
    return `${JSON.stringify(pkg, null, 2)}\n`
  },

  listDependencies(fileContent: string): ManifestDependency[] {
    const pkg = JSON.parse(fileContent)
    return DEPENDENCY_FIELDS.flatMap((field) =>
      Object.entries<unknown>(pkg[field] ?? {})
        .filter((entry): entry is [string, string] => typeof entry[1] === "string")
        .map(([name, range]) => ({ name, range, ...(field === "devDependencies" && { dev: true }) })))
  },

  setDependencyRange(fileContent: string, name: string, range: string): string {
    const pkg = JSON.parse(fileContent)
    for (const field of DEPENDENCY_FIELDS) {
      if (typeof pkg[field]?.[name] === "string") pkg[field][name] = range
    }
    return `${JSON.stringify(pkg, null, 2)}\n`
  }
}

registerAdapter(npmAdapter)

export default npmAdapter
