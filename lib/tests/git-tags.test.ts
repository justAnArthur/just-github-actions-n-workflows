import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { findLastStable, getCommitMessagesSince, getCommitsFromTheLastStable } from "../src/git/get-commits-from-the-last-stable"
import { getLastStableTag } from "../src/git/get-last-stable-tag-commit"
import { tagAndPushAll } from "../src/git/tag-n-push"
import type { Manifest } from "../src/manifests"
import { makeRepo } from "./support/git-repo"

let repo: Awaited<ReturnType<typeof makeRepo>>
let cwd: string

beforeEach(async () => {
  repo = await makeRepo()
  cwd = process.cwd()
  process.chdir(repo.dir)
})

afterEach(async () => {
  process.chdir(cwd)
  await repo.cleanup()
})

const manifest = (name: string): Manifest => ({
  name, version: "1.0.0-rc.3", priority: undefined, dockerfilePath: undefined,
  dockerContext: undefined, scopeAliases: [], deployTargets: []
})

describe("last stable tag", () => {
  test("a quote in the scope is a pattern, not shell", async () => {
    await repo.commit("feat(a): one")
    const scope = `a'; touch pwned; echo '`
    expect(await getLastStableTag(scope)).toEqual({ tag: "", commit: "" })
    expect(existsSync(join(repo.dir, "pwned"))).toBe(false)
  })

  test("finds the newest stable tag, ignoring prereleases", async () => {
    const first = await repo.commit("feat(a): one")
    await repo.git("tag", "a@1.0.0")
    await repo.commit("feat(a): two")
    await repo.git("tag", "a@1.1.0-canary.0")
    expect(await getLastStableTag("a")).toEqual({ tag: "a@1.0.0", commit: first })
  })

  test("an rc-only package reads its whole history, so it can be promoted", async () => {
    await repo.commit("feat(a): one")
    await repo.commit("fix(a): two")
    expect(await findLastStable(manifest("a"))).toEqual({ tag: "", commit: "" })
    const commits = await getCommitsFromTheLastStable(manifest("a"))
    expect(commits.map((c) => c.trim())).toEqual(["fix(a): two", "feat(a): one"])
  })

  test("commits since a stable tag", async () => {
    const first = await repo.commit("feat(a): one")
    await repo.commit("fix(a): two")
    expect((await getCommitMessagesSince(first)).map((c) => c.trim())).toEqual(["fix(a): two"])
  })
})

describe("tagAndPushAll", () => {
  test("pushes every tag with its annotation in one push", async () => {
    await repo.commit("feat(a): one")
    await tagAndPushAll([
      { name: "a@1.0.0", annotation: { deployTargets: ["npm"] } },
      { name: "b@1.0.0", annotation: { deployTargets: [] } }
    ])
    const remoteTags = await repo.git("ls-remote", "--tags", "origin")
    expect(remoteTags).toContain("refs/tags/a@1.0.0")
    expect(remoteTags).toContain("refs/tags/b@1.0.0")
  })

  test("a rejected tag pushes none of them and drops the local tags", async () => {
    await repo.commit("feat(a): one")
    await repo.git("push", "-q", "origin", "main")
    // the remote already has b@1.0.0 on another commit, so pushing b@1.0.0 is rejected
    await repo.git("tag", "b@1.0.0")
    await repo.git("push", "-q", "origin", "b@1.0.0")
    await repo.git("tag", "-d", "b@1.0.0")
    await repo.commit("feat(a): two")

    await expect(tagAndPushAll([{ name: "a@1.1.0" }, { name: "b@1.0.0" }])).rejects.toThrow()
    const remoteTags = await repo.git("ls-remote", "--tags", "origin")
    expect(remoteTags).not.toContain("a@1.1.0")
    expect(await repo.git("tag", "-l")).toBe("")
  })
})
