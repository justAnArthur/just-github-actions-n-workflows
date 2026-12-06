import * as fs from "node:fs/promises"
import * as path from "node:path"

import { registerAdapter, type Manifest, type ManifestAdapter } from "../registry"

const LINE = /^(\s*)([A-Za-z0-9_.-]+)(\s*[=:]\s*)(.*?)\s*$/

function properties(content: string): Record<string, string> {
  const props: Record<string, string> = {}
  for (const line of content.split("\n")) {
    if (/^\s*[#!]/.test(line)) continue
    const m = LINE.exec(line)
    if (m) props[m[2]] = m[4]
  }
  return props
}

async function rootProjectName(dir: string): Promise<string | null> {
  for (const file of ["settings.gradle.kts", "settings.gradle"]) {
    try {
      const content = await fs.readFile(path.join(dir, file), "utf-8")
      const name = content.match(/rootProject\.name\s*=\s*["']([^"']+)["']/)?.[1]
      if (name) return name
    } catch {
      // no such settings file
    }
  }
  return null
}

const list = (value: string | undefined) => (value ?? "").split(",").map((s) => s.trim()).filter(Boolean)

// gradle.properties with a `version=` line. the name is `justactions.name`, else
// settings.gradle(.kts)'s rootProject.name, else the folder's name.
const gradleAdapter: ManifestAdapter = {
  fileName: "gradle.properties",

  async parseManifest(fileContent: string, filePath?: string): Promise<Manifest | null> {
    const props = properties(fileContent)
    if (!props.version) return null
    const dir = filePath ? path.dirname(filePath) : ""
    const name = props["justactions.name"] || (dir && await rootProjectName(dir)) || (dir && path.basename(dir))
    if (!name) return null
    return {
      name,
      version: props.version,
      priority: props["justactions.priority"] ? Number(props["justactions.priority"]) : undefined,
      dockerfilePath: props["justactions.dockerfilePath"],
      dockerContext: props["justactions.dockerContext"],
      scopeAliases: list(props["justactions.gitCommitScopeRelatedNames"]),
      deployTargets: list(props["justactions.deployTargets"])
    }
  },

  setManifestVersion(fileContent: string, version: string): string {
    let found = false
    const lines = fileContent.split("\n").map((line) => {
      const m = LINE.exec(line)
      if (found || !m || m[2] !== "version" || /^\s*[#!]/.test(line)) return line
      found = true
      return `${m[1]}version${m[3]}${version}`
    })
    if (!found) throw new Error("gradle.properties: no version= line to update")
    return lines.join("\n")
  }
}

registerAdapter(gradleAdapter)

export default gradleAdapter
