import * as fs from "node:fs/promises"
import * as path from "node:path"
import { exec } from "../exec"
import { log } from "../github"
import { memberVersions, type PlannedRelease } from "./plan"

// a group member that lives in a git submodule (e.g. swift/ pointing at the Swift mirror):
// its version is committed and tagged in the submodule's own repository, and the parent's
// bump commit carries the moved gitlink
export type SubmoduleRelease = {
  /** absolute path of the submodule's working tree */
  dir: string;
  /** its path in the parent repository */
  path: string;
  remote: string;
  branch: string;
  /** the plain semver tag SwiftPM reads, e.g. 0.2.0 */
  tag: string;
  commit: string;
  /** the tag was already on the remote with this content (a rerun): nothing was pushed */
  reused: boolean;
}

async function isFile(p: string): Promise<boolean> {
  try {
    return (await fs.stat(p)).isFile()
  } catch {
    return false
  }
}

// the submodule (a folder whose .git is a file) holding the file, below rootDir
export async function submoduleRootOf(file: string, rootDir: string): Promise<string | undefined> {
  const root = path.resolve(rootDir)
  let dir = path.dirname(path.resolve(file))
  while (dir !== root && dir.startsWith(root + path.sep)) {
    if (await isFile(path.join(dir, ".git"))) return dir
    dir = path.dirname(dir)
  }
  return undefined
}

const git = (cwd: string, ...args: string[]) => exec(["git", ...args], { cwd }).then((s) => s.trim())
const tryGit = (cwd: string, ...args: string[]) => git(cwd, ...args).catch(() => "")

async function isAncestor(cwd: string, a: string, b: string): Promise<boolean> {
  return exec(["git", "merge-base", "--is-ancestor", a, b], { cwd }).then(() => true, () => false)
}

async function changedBetween(cwd: string, a: string, b: string): Promise<string[]> {
  return (await git(cwd, "diff", "--name-only", a, b)).split("\n").filter(Boolean)
}

// the branch the submodule releases on: `branch` in .gitmodules, else main
async function submoduleBranch(rootDir: string, subPath: string): Promise<string> {
  const paths = await tryGit(rootDir, "config", "-f", ".gitmodules", "--get-regexp", "^submodule\\..*\\.path$")
  for (const line of paths.split("\n")) {
    const [key, value] = line.split(/\s+/)
    if (value !== subPath) continue
    const name = key.replace(/^submodule\./, "").replace(/\.path$/, "")
    const branch = await tryGit(rootDir, "config", "-f", ".gitmodules", "--get", `submodule.${name}.branch`)
    if (branch && branch !== ".") return branch
  }
  return "main"
}

async function identity(rootDir: string): Promise<string[]> {
  const name = await tryGit(rootDir, "config", "user.name")
  const email = await tryGit(rootDir, "config", "user.email")
  return [...(name ? ["-c", `user.name=${name}`] : []), ...(email ? ["-c", `user.email=${email}`] : [])]
}

// commits and tags the new version in each submodule that holds a released member, and
// pushes branch and tag atomically. run after the versions are written and before the
// parent's commit, which then picks up the moved gitlink.
//
// a rerun is safe: when the tag already exists on the submodule's remote with the same
// content on top of the pinned commit, the submodule moves to it and nothing is pushed.
// the remote branch may be ahead of the pinned commit only by version-file changes (an
// earlier run whose parent push failed); other changes there stop the release.
export async function releaseSubmodules(
  plan: PlannedRelease[],
  rootDir: string,
  message: string
): Promise<SubmoduleRelease[]> {
  const bySubmodule = new Map<string, { version: string; files: string[] }>()
  for (const [manifest, version] of memberVersions(plan)) {
    const dir = await submoduleRootOf(manifest.path, rootDir)
    if (!dir) continue
    const entry = bySubmodule.get(dir) ?? { version, files: [] }
    if (entry.version !== version) {
      throw new Error(`${path.relative(rootDir, dir)}: members released at two versions (${entry.version}, ${version})`)
    }
    entry.files.push(path.relative(dir, manifest.path))
    bySubmodule.set(dir, entry)
  }

  const releases: SubmoduleRelease[] = []
  const who = await identity(rootDir)

  for (const [dir, { version, files }] of bySubmodule) {
    const subPath = path.relative(rootDir, dir).split(path.sep).join("/")
    const remote = "origin"
    const branch = await submoduleBranch(rootDir, subPath)
    const tag = version
    const wanted = new Map(await Promise.all(files.map(async (f) => [f, await fs.readFile(path.join(dir, f), "utf-8")] as const)))
    const sameContent = async (commit: string) => {
      for (const [f, content] of wanted) {
        if ((await tryGit(dir, "show", `${commit}:${f}`)) !== content.trim()) return false
      }
      return true
    }
    const onlyVersionFiles = (changed: string[]) => changed.every((f) => files.includes(f))

    const dirty = (await exec(["git", "status", "--porcelain", "-z"], { cwd: dir })).split("\0").filter(Boolean).map((l) => l.slice(3))
    if (!onlyVersionFiles(dirty)) {
      throw new Error(`${subPath}: uncommitted changes besides the version file: ${dirty.join(", ")}`)
    }

    await git(dir, "fetch", "--quiet", "--tags", remote, `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`)
      .catch(() => git(dir, "fetch", "--quiet", "--tags", remote)) // an empty mirror has no branch yet
    const pinned = await git(dir, "rev-parse", "HEAD")

    const tagged = await tryGit(dir, "rev-parse", "-q", "--verify", `refs/tags/${tag}^{commit}`)
    if (tagged) {
      if (await isAncestor(dir, pinned, tagged) && onlyVersionFiles(await changedBetween(dir, pinned, tagged)) && await sameContent(tagged)) {
        await git(dir, "checkout", "--quiet", "--force", tagged)
        log.info(`${subPath}: ${remote} already has ${tag} at ${tagged.slice(0, 8)} (an earlier run), using it`)
        releases.push({ dir, path: subPath, remote, branch, tag, commit: tagged, reused: true })
        continue
      }
      throw new Error(`${subPath}: tag ${tag} already exists on ${remote} at ${tagged.slice(0, 8)} with other content`)
    }

    const tip = await tryGit(dir, "rev-parse", "-q", "--verify", `refs/remotes/${remote}/${branch}`)
    if (tip && tip !== pinned && !(await isAncestor(dir, tip, pinned))) {
      if (!(await isAncestor(dir, pinned, tip)) || !onlyVersionFiles(await changedBetween(dir, pinned, tip))) {
        throw new Error(
          `${subPath}: ${remote}/${branch} (${tip.slice(0, 8)}) has moved past the pinned commit ${pinned.slice(0, 8)} ` +
          "with other changes. update the submodule pointer in the parent first."
        )
      }
      // only an earlier run's version commit is ahead: build on it
      await git(dir, "checkout", "--quiet", "--force", tip)
      for (const [f, content] of wanted) await fs.writeFile(path.join(dir, f), content)
    }

    await git(dir, "add", "--", ...files)
    await exec(["git", ...who, "commit", "--quiet", "-m", message], { cwd: dir })
    const commit = await git(dir, "rev-parse", "HEAD")
    await git(dir, "tag", tag)
    try {
      await git(dir, "push", "--atomic", remote, `HEAD:refs/heads/${branch}`, `refs/tags/${tag}`)
    } catch (err) {
      await tryGit(dir, "tag", "-d", tag)
      throw new Error(`${subPath}: pushing ${branch} and tag ${tag} to ${remote} failed, nothing was released: ${err}`)
    }
    log.info(`${subPath}: pushed ${branch} and tag ${tag} (${commit.slice(0, 8)}) to ${remote}`)
    releases.push({ dir, path: subPath, remote, branch, tag, commit, reused: false })
  }

  return releases
}

// what is left after the submodule pushes when the parent's push fails
export function strandedReport(releases: SubmoduleRelease[], parentError: unknown): string {
  const pushed = releases.filter((r) => !r.reused)
  const lines = [
    `the parent's bump commit and tags were NOT pushed: ${parentError}`,
    ...pushed.map((r) =>
      `  ${r.path}: ${r.remote} already has branch ${r.branch} at ${r.commit.slice(0, 8)} and tag ${r.tag}, ` +
      "which no parent commit points at yet"),
    "a rerun of the bump reuses those tags when it releases the same version; if it releases another one,",
    "the tags above stay on the mirror unreferenced. nothing was deleted: remove them by hand if they must go."
  ]
  return lines.join("\n")
}
