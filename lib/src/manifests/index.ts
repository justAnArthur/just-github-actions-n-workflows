export type { DeployTarget, Manifest, ManifestAdapter, ManifestDependency, ManifestModule } from "./registry"
export { registerAdapter, getAdapters } from "./registry"

// importing these modules triggers their self-registration.
import "./adapters/npm"
import "./adapters/maven"
import "./adapters/cargo"
import "./adapters/capability"
import "./adapters/swift-version"
import "./adapters/gradle"

export { findManifests, parseManifest, findManifestByName, findManifestsByScope, updateManifest, getManifestSearchDir } from "./discovery"
