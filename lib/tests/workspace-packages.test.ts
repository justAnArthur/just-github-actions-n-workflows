import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"
import { findWorkspacePackages } from "../src/manifests/workspace-packages"

let root: string
afterEach(() => rmSync(root, { recursive: true }))

async function dirs(workspaces: unknown, packages: string[]) {
  root = mkdtempSync(join(tmpdir(), "workspace-packages-"))
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "root", workspaces }))
  for (const dir of packages) {
    mkdirSync(join(root, dir), { recursive: true })
    writeFileSync(join(root, dir, "package.json"), JSON.stringify({ name: dir }))
  }
  return (await findWorkspacePackages(root)).map((p) => relative(root, p.dir) || ".").sort()
}

describe("findWorkspacePackages", () => {
  const packages = ["packages/a", "packages/build", "packages/skip", "libs/deep/b", "solo", "examples/a", "packages/a/node_modules/x"]

  test("the root and what the workspaces globs match, whatever the folder is called", async () => {
    expect(await dirs(["./packages/*", "libs/**", "solo/", "!packages/skip"], packages))
      .toEqual([".", "libs/deep/b", "packages/a", "packages/build", "solo"])
  })

  test("the object form of workspaces", async () => {
    expect(await dirs({ packages: ["solo"] }, packages)).toEqual([".", "solo"])
  })

  test("a repo without workspaces: every package.json discovery finds", async () => {
    expect(await dirs(undefined, ["solo", "examples/a"])).toEqual([".", "examples/a", "solo"])
  })
})
