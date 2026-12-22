// resolve-build-order/src/index.ts
// ---
// writes the `builds` output: one "<name> <dir>" line per package the publish has to
// build, in order. see buildOrder.ts.
// ---

import { relative, resolve } from "node:path"
import { findWorkspacePackages, readPackage } from "@justanarthur/just-github-actions-n-workflows-lib/manifests/workspace-packages"
import { getEnv, getRequiredEnv, log, setOutput } from "@justanarthur/just-github-actions-n-workflows-lib/github"
import { buildOrder, workspaceDependencies } from "./buildOrder"

log.group("resolve-build-order")

const root = getEnv("GITHUB_WORKSPACE", process.cwd())
const targetDir = resolve(root, getRequiredEnv("PKG_DIR"))

const own = await readPackage(targetDir)
// a package without `workspace:` dependencies needs no bun.lock (bun writes none without dependencies)
const packages = workspaceDependencies(own).length > 0 ? await findWorkspacePackages(root, targetDir) : []
// the package being published need not be a member itself
const target = packages.find((p) => p.dir === targetDir) ?? own

const builds = buildOrder(packages, target, (message) => log.info(message)).map((p) => `${p.pkg.name} ${relative(root, p.dir) || "."}`)

log.info(builds.length > 0 ? `build order:\n${builds.join("\n")}` : "nothing to build")
setOutput("builds", builds.join("\n"))

log.groupEnd()
