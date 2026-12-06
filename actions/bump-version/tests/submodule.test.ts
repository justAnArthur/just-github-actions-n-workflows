import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { exec } from "@justanarthur/just-github-actions-n-workflows-lib/exec"
import { findManifests } from "@justanarthur/just-github-actions-n-workflows-lib/manifests"

// a parent repo whose swift/ is a git submodule of a (local, bare) mirror repository: the
// Swift package's version is committed and tagged in the mirror, and the parent's bump
// commit moves the gitlink next to the other members
const SCRIPT = join(import.meta.dir, "../src/index.ts")
const json = (v: unknown) => JSON.stringify(v, null, 2) + "\n"
const ENV = {
  GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com",
  GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
  // local paths as submodule remotes
  GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "protocol.file.allow", GIT_CONFIG_VALUE_0: "always"
}

let root: string
let parent: string
let parentRemote: string
let mirror: string

const git = (cwd: string, ...args: string[]) => exec(["git", ...args], { cwd, env: ENV }).then((s) => s.trim())

async function write(dir: string, files: Record<string, string>) {
  for (const [p, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, p)), { recursive: true })
    await writeFile(join(dir, p), content)
  }
}

async function bump(sha: string, message: string, files: string[]): Promise<{ ok: boolean; log: string; output: string }> {
  const outFile = join(root, `out-${Math.random()}`)
  await writeFile(outFile, "")
  const event = { commits: [{ id: sha, message, modified: files }] }
  try {
    const log = await exec(["bun", "run", SCRIPT], {
      cwd: parent,
      env: { ...ENV, GITHUB_EVENT: JSON.stringify(event), GITHUB_REF: "refs/heads/main", GITHUB_REF_NAME: "main", GITHUB_OUTPUT: outFile },
      timeoutMs: 60_000
    })
    return { ok: true, log, output: await readFile(outFile, "utf-8") }
  } catch (err) {
    return { ok: false, log: String(err), output: await readFile(outFile, "utf-8") }
  }
}

const remoteTags = async (bare: string) =>
  (await git(bare, "ls-remote", "--tags", "--refs", bare)).split("\n").filter(Boolean).map((l) => l.split("refs/tags/")[1]).sort()

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "justactions-submodule-"))
  mirror = join(root, "just-kit-swift.git")
  parentRemote = join(root, "just-kit.git")
  parent = join(root, "just-kit")
  await git(root, "init", "-q", "--bare", "-b", "main", mirror)
  await git(root, "init", "-q", "--bare", "-b", "main", parentRemote)

  // the mirror as it is today: the Swift package at its root, version 0.1.0
  const seed = join(root, "seed")
  await git(root, "clone", "-q", mirror, seed)
  await write(seed, {
    "Package.swift": '// swift-tools-version: 6.0\nimport PackageDescription\n\nlet package = Package(name: "just-kit-swift")\n',
    "VERSION": "0.1.0\n",
    "Sources/KitClaudeCode/Kit.swift": "public enum Kit {}\n"
  })
  await git(seed, "add", "-A")
  await git(seed, "commit", "-q", "-m", "feat: Swift package")
  await git(seed, "push", "-q", "origin", "HEAD:main")

  await git(root, "clone", "-q", parentRemote, parent)
  await write(parent, {
    ".justactions.yml": "release:\n  groups:\n    claude-code: [spec/claude-code, ts/claude-code, swift]\n",
    "package.json": json({ name: "just-kit", private: true, workspaces: ["ts/*"] }),
    "spec/claude-code/capability.json": '{ "name": "claude-code", "version": "0.1.0", "languages": ["ts", "swift"] }\n',
    "ts/claude-code/package.json": json({ name: "@justanarthur/kit-claude-code", version: "0.1.0" }),
    "ts/claude-code/src/index.ts": "export {}\n"
  })
  await git(parent, "submodule", "add", "-q", "-b", "main", mirror, "swift")
  // another submodule, not a group member: never discovered
  await git(parent, "submodule", "add", "-q", mirror, "vendor/other")
  await git(parent, "add", "-A")
  await git(parent, "commit", "-q", "-m", "chore: scaffold")
  await git(parent, "push", "-q", "-u", "origin", "main")
}, 60_000)

afterAll(async () => {
  await rm(root, { recursive: true, force: true })
})

describe("a release group with a member in a git submodule", () => {
  test("discovery finds the member in the submodule and skips other submodules", async () => {
    const names = (await findManifests(parent)).filter((m) => m.version).map((m) => [m.name, m.path.slice(parent.length + 1)]).sort()
    expect(names).toEqual([
      ["@justanarthur/kit-claude-code", "ts/claude-code/package.json"],
      ["claude-code", "spec/claude-code/capability.json"],
      ["just-kit-swift", "swift/VERSION"]
    ])
  })

  test("a parent push that fails after the mirror push says what is left, and a rerun reuses the mirror tag", async () => {
    const message = "feat: stream partial events"
    await write(parent, { "ts/claude-code/src/index.ts": "export const partial = true\n" })
    await git(parent, "add", "-A")
    await git(parent, "commit", "-q", "-m", message)
    await git(parent, "push", "-q", "origin", "main")
    const sha = await git(parent, "rev-parse", "HEAD")
    const pinnedBefore = await git(parent, "rev-parse", "HEAD:swift")

    // the parent's remote refuses every push
    const hook = join(parentRemote, "hooks", "pre-receive")
    await writeFile(hook, "#!/bin/sh\necho 'rejected for the test' >&2\nexit 1\n")
    await chmod(hook, 0o755)

    const failed = await bump(sha, message, ["ts/claude-code/src/index.ts"])
    expect(failed.ok).toBe(false)
    expect(failed.log).toContain("the parent's bump commit and tags were NOT pushed")
    expect(failed.log).toMatch(/swift: origin already has branch main at [0-9a-f]{8} and tag 0\.2\.0/)
    // the mirror keeps what it got; nothing was deleted there
    expect(await remoteTags(mirror)).toEqual(["0.2.0"])
    expect(await remoteTags(parentRemote)).toEqual([])

    // what bump-version.yml does before a retry: back to the remote's tip, submodules too
    await rm(hook)
    await git(parent, "reset", "-q", "--hard", "origin/main")
    await git(parent, "submodule", "update", "-q", "--force")
    expect(await git(parent, "rev-parse", "HEAD:swift")).toBe(pinnedBefore)

    const ok = await bump(sha, message, ["ts/claude-code/src/index.ts"])
    expect(ok.log).toContain("swift: origin already has 0.2.0")
    expect(ok.ok).toBe(true)

    // one tag on the mirror, at its branch tip, holding the new VERSION
    expect(await remoteTags(mirror)).toEqual(["0.2.0"])
    const mirrorTag = await git(mirror, "rev-parse", "0.2.0^{commit}")
    expect(await git(mirror, "rev-parse", "main")).toBe(mirrorTag)
    expect(await git(mirror, "show", "0.2.0:VERSION")).toBe("0.2.0")
    expect(await git(mirror, "log", "-1", "--format=%s", "0.2.0")).toStartWith("chore[skip bump]:")

    // the parent's one bump commit carries the gitlink next to the other members
    const bumpCommit = await git(parentRemote, "rev-parse", "main")
    expect(await git(parentRemote, "rev-parse", "main:swift")).toBe(mirrorTag)
    const changed = (await git(parentRemote, "show", "--name-only", "--format=", bumpCommit)).split("\n").sort()
    expect(changed).toEqual(["spec/claude-code/capability.json", "swift", "ts/claude-code/package.json"])
    expect(await remoteTags(parentRemote)).toEqual([
      "@justanarthur/kit-claude-code@0.2.0", "claude-code@0.2.0", "just-kit-swift@0.2.0"
    ])
    // the other submodule was not touched
    expect(await git(parentRemote, "rev-parse", "main:vendor/other")).toBe(pinnedBefore)
  }, 120_000)

  test("publish-swift-mirror's submodule mode accepts the tag at the pinned commit and refuses another", async () => {
    const yml = Bun.YAML.parse(await readFile(join(import.meta.dir, "../../../workflows/publish-swift-mirror-on-tag.yml"), "utf-8")) as any
    const run: string = yml.jobs["publish-swift-mirror"].steps.find((s: any) => s.name?.startsWith("Publish to the mirror")).run
    const block = run.slice(run.indexOf("# submodule mode"), run.indexOf('split="$(git subtree split'))
    const check = async (version: string) => {
      const res = Bun.spawnSync(["bash", "-c", `set -euo pipefail\n${block}\necho NOT-SUBMODULE`], {
        cwd: parent,
        env: { ...process.env, ...ENV, DIR: "swift", MIRROR: "o/just-kit-swift", TAG: `just-kit-swift@${version}`, remote: mirror, version },
        stderr: "pipe"
      })
      return `exit=${res.exitCode} ${res.stdout.toString()}${res.stderr.toString()}`
    }

    expect(await check("0.2.0")).toMatch(/^exit=0 submodule mode: .* nothing to push/)
    expect(await check("0.9.9")).toMatch(/^exit=1 ::error::.*has no tag 0\.9\.9/)
    // the tag on the mirror at another commit than the one the parent pins
    await git(mirror, "tag", "0.3.0", "main~1")
    expect(await check("0.3.0")).toMatch(/^exit=1 ::error::.*has 0\.3\.0 at [0-9a-f]+, but just-kit-swift@0\.3\.0 pins swift at/)
    await git(mirror, "tag", "-d", "0.3.0")
  })

  test("a mirror that moved past the pinned commit with other changes stops the release before any push", async () => {
    const other = join(root, "other-clone")
    await git(root, "clone", "-q", mirror, other)
    await write(other, { "Sources/KitClaudeCode/New.swift": "public enum New {}\n" })
    await git(other, "add", "-A")
    await git(other, "commit", "-q", "-m", "feat: new")
    await git(other, "push", "-q", "origin", "HEAD:main")

    await git(parent, "fetch", "-q", "origin")
    await git(parent, "reset", "-q", "--hard", "origin/main")
    await write(parent, { "ts/claude-code/src/index.ts": "export const more = true\n" })
    await git(parent, "add", "-A")
    await git(parent, "commit", "-q", "-m", "fix: more")
    await git(parent, "push", "-q", "origin", "main")
    const sha = await git(parent, "rev-parse", "HEAD")
    const before = await git(parentRemote, "rev-parse", "main")

    const res = await bump(sha, "fix: more", ["ts/claude-code/src/index.ts"])
    expect(res.ok).toBe(false)
    expect(res.log).toContain("has moved past the pinned commit")
    expect(await remoteTags(mirror)).toEqual(["0.2.0"])
    expect(await git(parentRemote, "rev-parse", "main")).toBe(before)
  }, 60_000)
})

describe("a group member in a submodule that is not checked out", () => {
  test("names the submodule and the secret it needs", async () => {
    const fresh = join(root ?? tmpdir(), "fresh")
    await git(dirname(fresh), "clone", "-q", parentRemote, fresh)
    const { loadReleaseContext } = await import("@justanarthur/just-github-actions-n-workflows-lib/release")
    await expect(loadReleaseContext(fresh)).rejects.toThrow(/swift is a git submodule: check it out first/)
  })
})
