import * as fs from "node:fs/promises"
import * as path from "node:path"
import { findManifests } from "./index"

export type WorkspacePackage = { dir: string; content: string; pkg: { name?: string; version?: string; scripts?: { build?: string } } }

export async function readPackage(dir: string): Promise<WorkspacePackage> {
  const content = await fs.readFile(path.join(dir, "package.json"), "utf-8")
  return { dir: path.resolve(dir), content, pkg: JSON.parse(content) }
}

// the repo's packages a `workspace:` spec can name: the root's and those its `workspaces`
// globs match, as bun reads them. a repo that declares none: every package.json found
export async function findWorkspacePackages(root: string): Promise<WorkspacePackage[]> {
  const rootPackage = path.join(root, "package.json")
  const declared = await Bun.file(rootPackage).exists() ? (await Bun.file(rootPackage).json()).workspaces : undefined
  const globs: string[] | undefined = Array.isArray(declared) ? declared : declared?.packages

  if (!globs) {
    const found = (await findManifests(root)).filter((m) => path.basename(m.path) === "package.json")
    return Promise.all(found.map((m) => readPackage(path.dirname(m.path))))
  }

  const clean = (glob: string) => glob.replace(/^\.\//, "").replace(/\/+$/, "")
  const excluded = globs.filter((g) => g.startsWith("!")).map((g) => new Bun.Glob(clean(g.slice(1))))
  const dirs = new Set(["."])
  for (const glob of globs.filter((g) => !g.startsWith("!"))) {
    for await (const file of new Bun.Glob(`${clean(glob)}/package.json`).scan({ cwd: root })) {
      const dir = path.dirname(file)
      if (!dir.split(path.sep).includes("node_modules") && !excluded.some((e) => e.match(dir))) dirs.add(dir)
    }
  }
  return Promise.all([...dirs].map((dir) => readPackage(path.join(root, dir))))
}
