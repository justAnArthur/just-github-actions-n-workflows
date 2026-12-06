import type { Dirent } from "node:fs"
import * as fs from "node:fs/promises"
import * as path from "node:path"

import type { Manifest } from "./registry"
import { getAdapters } from "./registry"
import { findSettingsFile } from "../settings"

// never searched, whatever exclude set a caller passes: dependencies and other checkouts
// (git worktrees under .worktrees/, .claude/worktrees/) hold copies of the repo's manifests
export const ALWAYS_EXCLUDE = new Set(["node_modules", ".git", ".worktrees"])

export const DEFAULT_EXCLUDE = new Set([
  ".worktrees",
  "node_modules",
  ".git",
  ".github",
  "dist",
  "build",
  "out",
  "target",
  ".next"
])

// the folders named by release.groups entries, absolute: a group member may live in a
// git submodule, which discovery otherwise skips like any other checkout
export async function groupMemberDirs(dir: string): Promise<string[]> {
  const found = await findSettingsFile(dir)
  if (!found) return []
  const entries = Object.values(found.settings.release?.groups ?? {}).flat()
  return entries.map((e) => path.resolve(found.dir, e.replace(/\/+$/, "")))
}

// another checkout (a .git file) is entered only when a group entry is it or lies inside it
function checkoutAllowed(dir: string, allowed: string[]): boolean {
  return allowed.some((a) => a === dir || a.startsWith(dir + path.sep))
}

export async function findManifests<R = Manifest & { path: string }>(
  dir: string,
  opts: { exclude?: Set<string>; results?: R[]; nested?: boolean; allowCheckouts?: string[] } = {}
): Promise<R[]> {
  const exclude = opts.exclude || DEFAULT_EXCLUDE
  const results = opts.results || []
  const allowCheckouts = opts.allowCheckouts ?? (opts.nested ? [] : await groupMemberDirs(dir))
  const targetFilenames = new Set(
    getAdapters().map((a) => a.fileName).filter(Boolean)
  )

  let entries: Dirent[]
  try {
    entries = await fs.readdir(dir, { withFileTypes: true })
  } catch {
    return results
  }

  // a .git file marks another checkout (a linked worktree or a submodule): not ours,
  // unless it is (or holds) a release group member, such as a Swift package submodule
  if (opts.nested && entries.some((e) => e.name === ".git" && e.isFile()) && !checkoutAllowed(path.resolve(dir), allowCheckouts)) {
    return results
  }

  for (const entry of entries) {
    const full = path.join(dir, entry.name)

    if (entry.isFile() && targetFilenames.has(entry.name)) {
      const manifest = await parseManifest(full)
      // null means the file is not a versioned module on its own
      if (manifest) results.push({ ...manifest, path: full } as R)
    } else if (entry.isDirectory() && !exclude.has(entry.name) && !ALWAYS_EXCLUDE.has(entry.name)) {
      await findManifests(full, { exclude, results, nested: true, allowCheckouts })
    }
  }

  return results
}

export async function parseManifest(filePath: string): Promise<Manifest | null> {
  const fileName = path.basename(filePath)
  const adapter = getAdapters().find((a) => a.fileName === fileName)
  if (!adapter) throw new Error(`no manifest adapter for file: ${filePath}`)

  const content = await fs.readFile(filePath, "utf-8")
  return adapter.parseManifest(content, filePath)
}

type Scoped = Pick<Manifest, "name" | "scopeAliases">

// the first tier with a match wins, so a scope that is one package's own name never
// bumps another package that lists it as an alias
export function findManifestsByScope<M extends Scoped>(manifests: M[], scope: string): M[] {
  const byName = manifests.filter((m) => m.name === scope)
  if (byName.length > 0) return byName

  const byShortName = manifests.filter((m) => m.name.split("/").pop() === scope)
  if (byShortName.length === 1) return byShortName

  return manifests.filter((m) => m.scopeAliases.includes(scope))
}

export function findManifestByName<M extends Scoped>(manifests: M[], name: string): M | undefined {
  return findManifestsByScope(manifests, name)[0]
}

export async function updateManifest(
  filePath: string,
  newVersion: string
): Promise<void> {
  const fileName = path.basename(filePath)
  const adapter = getAdapters().find((a) => a.fileName === fileName)
  if (!adapter) throw new Error(`no manifest adapter for file: ${filePath}`)

  const content = await fs.readFile(filePath, "utf-8")
  const updated = await adapter.setManifestVersion(content, newVersion)
  await fs.writeFile(filePath, updated, "utf-8")
  await adapter.updateRelatedFiles?.(filePath, newVersion)
}

export function getManifestSearchDir(): string {
  const argv = process.argv.slice(2)
  const dirArgIndex = argv.findIndex((a) => !a.startsWith("-"))
  return dirArgIndex >= 0 ? path.resolve(argv[dirArgIndex]) : process.cwd()
}
