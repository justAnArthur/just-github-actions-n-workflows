import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { findManifests } from "../src/manifests"

let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "discovery-")) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

async function pkg(dir: string, name: string) {
  await mkdir(join(root, dir), { recursive: true })
  await writeFile(join(root, dir, "package.json"), JSON.stringify({ name, version: "1.0.0" }))
}

describe("findManifests skips other checkouts and dependencies", () => {
  test(".worktrees, node_modules and linked worktrees are never searched", async () => {
    await pkg("app", "app")
    await pkg(".worktrees/feature/app", "app-copy")
    await pkg("node_modules/dep", "dep")
    await pkg(".claude/worktrees/x/app", "claude-copy")
    await writeFile(join(root, ".claude/worktrees/x/.git"), "gitdir: /elsewhere\n")

    const names = (await findManifests(root)).map((m) => m.name)
    expect(names).toEqual(["app"])
  })

  test("a caller's own exclude set still skips them", async () => {
    await pkg("app", "app")
    await pkg(".worktrees/feature/app", "app-copy")
    await pkg("node_modules/dep", "dep")
    const names = (await findManifests(root, { exclude: new Set(["dist"]) })).map((m) => m.name)
    expect(names).toEqual(["app"])
  })
})
