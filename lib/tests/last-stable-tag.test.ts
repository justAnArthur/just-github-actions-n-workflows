import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { exec } from "../src/exec"
import { getLastStableTag } from "../src/git/get-last-stable-tag-commit"

let dir: string
const git = (...args: string[]) => exec(["git", ...args], { cwd: dir })
const commit = (msg: string) => git("commit", "-q", "--allow-empty", "-m", msg)
// annotated tags, dated so "newest created" and "highest version" disagree
const tag = (name: string, date: string) =>
  exec(["git", "tag", "-a", name, "-m", name], { cwd: dir, env: { ...process.env, GIT_COMMITTER_DATE: date } })

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "last-stable-tag-"))
  await git("init", "-q", "-b", "main")
  await git("config", "user.email", "test@example.com")
  await git("config", "user.name", "test")
  await commit("feat: one")
  await tag("@x/app@2.23.1", "2026-11-20T10:00:00Z")
  await commit("feat: two")
  await tag("@x/app@2.32.0", "2026-12-04T10:00:00Z")
  await commit("feat: three")
  await tag("@x/app@2.32.1-canary.0", "2026-12-05T10:00:00Z")
  // a hotfix on the older line, tagged after the newer release
  await git("switch", "-q", "-c", "hotfix", "@x/app@2.23.1")
  await commit("fix: hotfix")
  await tag("@x/app@2.23.2", "2026-12-07T10:00:00Z")
  await git("switch", "-q", "main")
})

afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe("getLastStableTag", () => {
  test("takes the highest stable version, not a newer hotfix tag on another branch", async () => {
    const found = await getLastStableTag("@x/app", dir)
    expect(found.tag).toBe("@x/app@2.32.0")
    expect(found.commit).toBe((await git("rev-list", "-n", "1", "refs/tags/@x/app@2.32.0")).trim())
  })

  test("on the hotfix branch, takes the hotfix line's release", async () => {
    await git("switch", "-q", "hotfix")
    try {
      expect((await getLastStableTag("@x/app", dir)).tag).toBe("@x/app@2.23.2")
    } finally {
      await git("switch", "-q", "main")
    }
  })

  test("empty for a scope without stable tags", async () => {
    expect(await getLastStableTag("@x/other", dir)).toEqual({ tag: "", commit: "" })
  })
})
