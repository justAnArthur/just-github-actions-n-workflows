import { registerAdapter, type Manifest, type ManifestAdapter } from "../registry"

// spec/<capability>/capability.json of a multi-language kit: { name, version, languages }.
// its version is the capability's, shared by every language through a release group.
const capabilityAdapter: ManifestAdapter = {
  fileName: "capability.json",

  parseManifest(fileContent: string): Manifest | null {
    const spec = JSON.parse(fileContent)
    if (typeof spec?.name !== "string" || !spec.name) return null
    const props = spec.properties ?? {}
    const scopeAliases = typeof props.gitCommitScopeRelatedNames === "string"
      ? props.gitCommitScopeRelatedNames.split(",").map((s: string) => s.trim()).filter(Boolean)
      : []
    return {
      name: spec.name,
      version: typeof spec.version === "string" ? spec.version : (undefined as unknown as string),
      priority: undefined,
      dockerfilePath: undefined,
      dockerContext: undefined,
      scopeAliases,
      // a spec is not published anywhere; its tag marks the capability's release
      deployTargets: []
    }
  },

  // only the top-level version value changes, the file keeps its own formatting
  setManifestVersion(fileContent: string, version: string): string {
    const updated = fileContent.replace(/("version"\s*:\s*")[^"]*(")/, `$1${version}$2`)
    if (JSON.parse(updated).version !== version) {
      throw new Error("capability.json: no top-level \"version\" string to update")
    }
    return updated
  }
}

registerAdapter(capabilityAdapter)

export default capabilityAdapter
