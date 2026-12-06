import * as fs from "node:fs/promises"
import * as path from "node:path"

import { registerAdapter, type Manifest, type ManifestAdapter } from "../registry"

const SEMVER_LINE = /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/

async function packageName(dir: string): Promise<string | null> {
  try {
    const manifest = await fs.readFile(path.join(dir, "Package.swift"), "utf-8")
    return manifest.match(/Package\s*\(\s*name\s*:\s*"([^"]+)"/)?.[1] ?? null
  } catch {
    return null
  }
}

// SwiftPM has no version field: it reads versions from git tags at a repo root. a Swift
// package in a monorepo keeps its version in a one-line VERSION file next to its
// Package.swift; publish-swift-mirror-on-tag tags the mirror with it. a VERSION file
// without a Package.swift beside it is someone else's and is skipped.
const swiftVersionAdapter: ManifestAdapter = {
  fileName: "VERSION",

  async parseManifest(fileContent: string, filePath?: string): Promise<Manifest | null> {
    if (!filePath) return null
    const name = await packageName(path.dirname(filePath))
    if (!name) return null
    const version = fileContent.split("\n").map((l) => l.trim()).find(Boolean) ?? ""
    if (!SEMVER_LINE.test(version)) return null
    return {
      name,
      version,
      priority: undefined,
      dockerfilePath: undefined,
      dockerContext: undefined,
      scopeAliases: [],
      deployTargets: ["swift-mirror"]
    }
  },

  setManifestVersion(_fileContent: string, version: string): string {
    return `${version}\n`
  }
}

registerAdapter(swiftVersionAdapter)

export default swiftVersionAdapter
