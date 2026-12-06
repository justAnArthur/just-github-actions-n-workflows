import type { ManifestDependency } from "../registry"

type DepTables = Record<string, any>[]

// [dependencies], [dev-dependencies], [build-dependencies], their [target.*] forms and
// [workspace.dependencies]
function dependencyTables(parsed: any): DepTables {
  const kinds = ["dependencies", "dev-dependencies", "build-dependencies"]
  const tables: DepTables = kinds.map((k) => parsed?.[k]).filter(Boolean)
  for (const target of Object.values<any>(parsed?.target ?? {})) {
    for (const k of kinds) if (target?.[k]) tables.push(target[k])
  }
  if (parsed?.workspace?.dependencies) tables.push(parsed.workspace.dependencies)
  return tables
}

// dependencies with a version requirement; `{ workspace = true }` and path-only ones have none
export function listCargoDependencies(parsed: any): ManifestDependency[] {
  const out: ManifestDependency[] = []
  for (const table of dependencyTables(parsed)) {
    for (const [key, value] of Object.entries<any>(table)) {
      if (typeof value === "string") out.push({ name: key, range: value })
      else if (typeof value?.version === "string") out.push({ name: value.package ?? key, range: value.version })
    }
  }
  return out
}

// the keys the dependency is declared under (a renamed dependency has its own key)
function keysOf(parsed: any, name: string): Set<string> {
  const keys = new Set<string>()
  for (const table of dependencyTables(parsed)) {
    for (const [key, value] of Object.entries<any>(table)) {
      if ((typeof value === "object" && value?.package ? value.package : key) === name) keys.add(key)
    }
  }
  return keys
}

const TABLE = /^(?:target\..+\.)?(?:dev-|build-)?dependencies$|^workspace\.dependencies$/
const DOTTED = /^((?:target\..+\.)?(?:dev-|build-)?dependencies|workspace\.dependencies)\.("?)([A-Za-z0-9_-]+)\2$/
const ENTRY = /^(\s*)("?)([A-Za-z0-9_-]+)\2(\s*=\s*)(.*)$/
const VERSION = /(\bversion\s*=\s*)(["'])[^"']*\2/

// rewrites only the requirement strings of the dependency; every other byte stays
export function setCargoDependencyRange(content: string, parsed: any, name: string, range: string): string {
  const keys = keysOf(parsed, name)
  if (keys.size === 0) return content

  let table = ""
  return content.split("\n").map((line) => {
    const header = line.trim().match(/^\[([^\]]+)\]\s*(?:#.*)?$/)
    if (header) {
      table = header[1].replace(/\s+/g, "")
      return line
    }
    const dotted = table.match(DOTTED)
    if (dotted) {
      return keys.has(dotted[3]) && /^\s*version\s*=/.test(line) ? line.replace(VERSION, `$1$2${range}$2`) : line
    }
    if (!TABLE.test(table)) return line
    const entry = line.match(ENTRY)
    if (!entry || !keys.has(entry[3])) return line
    const value = entry[5]
    if (/^["']/.test(value)) return `${entry[1]}${entry[2]}${entry[3]}${entry[2]}${entry[4]}${value.replace(/^(["'])[^"']*\1/, `$1${range}$1`)}`
    if (value.startsWith("{")) return line.replace(VERSION, `$1$2${range}$2`)
    return line
  }).join("\n")
}
