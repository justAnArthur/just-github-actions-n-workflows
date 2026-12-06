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

describe("findManifests enters a checkout that is a release group member", () => {
  test("a submodule named in release.groups is searched, other checkouts are not", async () => {
    await writeFile(join(root, ".justactions.yml"), "release:\n  groups:\n    kit: [swift, app]\n")
    await pkg("app", "app")
    await mkdir(join(root, "swift"), { recursive: true })
    await writeFile(join(root, "swift/.git"), "gitdir: ../.git/modules/swift\n")
    await writeFile(join(root, "swift/Package.swift"), 'let package = Package(name: "kit-swift")\n')
    await writeFile(join(root, "swift/VERSION"), "0.1.0\n")
    await pkg("vendor/other", "other")
    await writeFile(join(root, "vendor/other/.git"), "gitdir: ../../.git/modules/other\n")

    const names = (await findManifests(root)).map((m) => m.name).sort()
    expect(names).toEqual(["app", "kit-swift"])
  })
})
