// pin-workspace-versions/src/index.ts
// ---
// rewrites a package's `workspace:` protocol dependencies to the concrete
// versions of its sibling workspace packages.
//
// why: `bun publish` substitutes `workspace:*` deps using the version
// recorded in the lockfile. after a version bump the lockfile can be stale
// (it is not refreshed by `bun install` short of a full re-resolve), so the
// published manifest ends up pinning the *previous* — sometimes
// non-existent — versions of sibling packages. resolving against each
// sibling's live manifest version right before publish makes the published
// dependency ranges deterministic and registry-resolvable.
//
// `workspace:<target>@<range>` (an alias) becomes `npm:<target>@<version>`. a
// workspace dependency with no versioned sibling fails the run (devDependencies are left alone): publishing it unresolved
// would break every install.
// ---

import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { findManifests } from "@justanarthur/just-github-actions-n-workflows-lib/manifests"
import { indexWorkspace, pinWorkspaceDeps, type WorkspaceIndex } from "./pinWorkspaceDeps"
import { getEnv, getRequiredEnv, log } from "@justanarthur/just-github-actions-n-workflows-lib/github"

log.group("pin-workspace-versions")

const dir = getRequiredEnv("PKG_DIR")
const root = getEnv("GITHUB_WORKSPACE", process.cwd())
const pkgPath = join(dir, "package.json")

const manifests = await findManifests(root)
let index: WorkspaceIndex
try {
  index = indexWorkspace(manifests)
} catch (err) {
  log.error(err instanceof Error ? err.message : String(err))
  log.groupEnd()
  process.exit(1)
}
log.info(`discovered ${index.versions.size} versioned workspace package(s)`)

let pkg: any
try {
  pkg = JSON.parse(readFileSync(pkgPath, "utf-8"))
} catch (err) {
  log.error(`could not read ${pkgPath}: ${err}`)
  log.groupEnd()
  process.exit(1)
}

let rewrites: string[]
try {
  rewrites = pinWorkspaceDeps(pkg, index)
} catch (err) {
  log.error(err instanceof Error ? err.message : String(err))
  log.groupEnd()
  process.exit(1)
}

for (const line of rewrites) log.info(line)

if (rewrites.length > 0) {
  writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`)
  log.info(`rewrote ${rewrites.length} workspace dependency spec(s) in ${pkgPath}`)
} else {
  log.info("no workspace: dependencies to rewrite")
}

log.groupEnd()
