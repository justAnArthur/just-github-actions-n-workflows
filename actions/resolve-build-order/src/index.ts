// resolve-build-order/src/index.ts
// ---
// writes the `builds` output: one "<name> <dir>" line per package the publish has to
// build, in order. see buildOrder.ts.
// ---

import { readFileSync } from "node:fs"
import { basename, dirname, relative, resolve } from "node:path"
import { findManifests } from "@justanarthur/just-github-actions-n-workflows-lib/manifests"
import { getEnv, getRequiredEnv, log, setOutput } from "@justanarthur/just-github-actions-n-workflows-lib/github"
import { buildOrder, type WorkspacePackage } from "./buildOrder"

log.group("resolve-build-order")

const root = getEnv("GITHUB_WORKSPACE", process.cwd())
const targetDir = resolve(root, getRequiredEnv("PKG_DIR"))

const packages: WorkspacePackage[] = (await findManifests(root))
  .filter((m) => basename(m.path) === "package.json")
  .map((m) => ({ dir: dirname(m.path), manifest: JSON.parse(readFileSync(m.path, "utf-8")) }))

const target = packages.find((p) => resolve(p.dir) === targetDir)
if (!target) throw new Error(`no package.json with a name in ${targetDir}`)

const builds = buildOrder(packages, target).map((p) => `${p.manifest.name} ${relative(root, p.dir) || "."}`)

log.info(builds.length > 0 ? `build order:\n${builds.join("\n")}` : "nothing to build")
setOutput("builds", builds.join("\n"))

log.groupEnd()
