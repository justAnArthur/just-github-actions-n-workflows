import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, relative } from "node:path"
import { findWorkspacePackages } from "../src/manifests/workspace-packages"

let root: string
afterEach(() => rmSync(root, { recursive: true }))

// writes the manifests, then lets bun write the lock of each workspace root
function repo(manifests: Record<string, object>, links: Record<string, string> = {}, roots = ["."]) {
  root = realpathSync(mkdtempSync(join(tmpdir(), "workspace-packages-")))
  for (const [dir, manifest] of Object.entries(manifests)) {
    mkdirSync(join(root, dir), { recursive: true })
    writeFileSync(join(root, dir, "package.json"), JSON.stringify(manifest))
  }
  for (const [link, to] of Object.entries(links)) {
    mkdirSync(dirname(join(root, link)), { recursive: true })
    symlinkSync(join(root, to), join(root, link))
  }
  for (const at of roots) expect(Bun.spawnSync(["bun", "install"], { cwd: join(root, at) }).exitCode).toBe(0)
}

const named = (name: string, more: object = {}) => ({ name, version: "1.0.0", ...more })

const members = async (from = ".") =>
  (await findWorkspacePackages(root, join(root, from))).map((p) => relative(root, p.dir) || ".").sort()

describe("findWorkspacePackages", () => {
  test("an excluded folder is left out", async () => {
    repo({ ".": named("root", { workspaces: ["packages/**", "!packages/old/**"] }), "packages/a": named("a"), "packages/old/b": named("b") })
    expect(await members()).toEqual([".", "packages/a"])
  })

  test("an excluded path listed again is a member", async () => {
    repo({ ".": named("root", { workspaces: ["packages/**", "!packages/old/**", "packages/old/kept"] }), "packages/a": named("a"), "packages/old/kept": named("kept") })
    expect(await members()).toEqual([".", "packages/a", "packages/old/kept"])
  })

  test("a symlinked member", async () => {
    repo({ ".": named("root", { workspaces: ["linked/*"] }), real: named("sym") }, { "linked/sym": "real" })
    expect(await members()).toEqual([".", "linked/sym"])
  })

  test("a nested workspace root: the lock that lists the package", async () => {
    repo({
      ".": named("root", { workspaces: ["apps/*"] }),
      "apps/app": named("app"),
      sdk: named("sdk", { workspaces: ["packages/*"] }),
      "sdk/packages/core": named("core")
    }, {}, [".", "sdk"])
    expect(await members("sdk/packages/core")).toEqual(["sdk", "sdk/packages/core"])
    expect(await members("apps/app")).toEqual([".", "apps/app"])
  })

  test("a folder named build is a member; a same-named package outside workspaces is not", async () => {
    repo({ ".": named("root", { workspaces: ["packages/*"] }), "packages/build": named("tool"), "examples/tool": named("tool") })
    expect(await members()).toEqual([".", "packages/build"])
  })

  test("a repo without workspaces has only its root", async () => {
    repo({ ".": named("root", { dependencies: { dep: "file:./dep" } }), dep: named("dep") })
    expect(await members()).toEqual(["."])
  })

  test("no bun.lock throws, saying how to get one", async () => {
    repo({ ".": named("root") })
    expect(existsSync(join(root, "bun.lock"))).toBe(false)
    writeFileSync(join(root, "bun.lockb"), "")
    await expect(members()).rejects.toThrow("bun install --save-text-lockfile")
  })
})
