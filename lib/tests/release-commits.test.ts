import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { exec } from "../src/exec"
import { readCommitRange, readCommits } from "../src/release/commits"

let dir: string
const git = (...args: string[]) => exec(["git", ...args], { cwd: dir })

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "release-commits-"))
  await git("init", "-q")
  await git("config", "user.email", "test@example.com")
  await git("config", "user.name", "test")
  writeFileSync(join(dir, "a.txt"), "a")
  await git("add", "a.txt")
  await git("commit", "-q", "-m", "feat(a): first\n\nbody line")
  writeFileSync(join(dir, "b.txt"), "b")
  await git("add", "b.txt")
  await git("commit", "-q", "-m", "fix(b): second")
})

afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe("release commits", () => {
  test("readCommitRange runs git without NUL bytes in argv and parses messages and files", async () => {
    const commits = await readCommitRange("HEAD", dir)
    expect(commits.map((c) => c.message.trim())).toEqual(["fix(b): second", "feat(a): first\n\nbody line"])
    expect(commits.map((c) => c.files)).toEqual([["b.txt"], ["a.txt"]])
    expect(commits.every((c) => /^[0-9a-f]{40}$/.test(c.sha!))).toBe(true)
  })

  test("readCommits keeps the given order", async () => {
    const [newest, oldest] = await readCommitRange("HEAD", dir)
    const commits = await readCommits([oldest.sha!, newest.sha!], dir)
    expect(commits.map((c) => c.sha)).toEqual([oldest.sha, newest.sha])
  })
})
