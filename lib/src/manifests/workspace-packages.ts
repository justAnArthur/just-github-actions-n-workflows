import * as fs from "node:fs/promises"
import * as path from "node:path"

export type WorkspacePackage = { dir: string; content: string; pkg: { name?: string; version?: string; scripts?: { build?: string } } }

export async function readPackage(dir: string): Promise<WorkspacePackage> {
  const content = await fs.readFile(path.join(dir, "package.json"), "utf-8")
  return { dir: path.resolve(dir), content, pkg: JSON.parse(content) }
}

// the packages a `workspace:` spec of the package in `dir` can name: the members bun itself
// wrote into bun.lock. the lock is the nearest one between `dir` and `root` that lists `dir`
// (a nested workspace root has its own), else the nearest one
export async function findWorkspacePackages(root: string, dir: string): Promise<WorkspacePackage[]> {
  const top = path.resolve(root)
  let nearest: { at: string; members: string[] } | undefined
  let found = nearest

  for (let at = path.resolve(dir); !found; at = path.dirname(at)) {
    const lock = Bun.file(path.join(at, "bun.lock"))
    if (await lock.exists()) {
      const { workspaces } = Bun.JSONC.parse(await lock.text()) as { workspaces: Record<string, unknown> }
      const here = { at, members: Object.keys(workspaces) }
      nearest ??= here
      if (here.members.includes(path.relative(at, path.resolve(dir)).split(path.sep).join("/"))) found = here
    }
    if (at === top || at === path.dirname(at)) break
  }

  const lock = found ?? nearest
  if (!lock) {
    throw new Error(`no bun.lock between ${path.resolve(dir)} and ${top}: the \`workspace:\` dependencies are resolved from it. run \`bun install --save-text-lockfile\` (it also replaces a binary bun.lockb) and commit bun.lock`)
  }
  return Promise.all(lock.members.map((member) => readPackage(path.join(lock.at, member))))
}
