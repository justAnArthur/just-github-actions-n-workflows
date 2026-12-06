import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import type { Manifest } from "../src/manifests"
import { buildUnits, loadReleaseContext, planPush, applyRelease, unitVersion, unitsByNames, type LocatedManifest } from "../src/release"
import { parseSettingsYaml } from "../src/settings"
import { makeRepo } from "./support/git-repo"

const ROOT = "/repo"

function m(name: string, dir: string, version: string | undefined = "1.0.0", file = "package.json", scopeAliases: string[] = []): LocatedManifest {
  return {
    name, version: version as string, priority: undefined, dockerfilePath: undefined, dockerContext: undefined,
    scopeAliases, deployTargets: [], path: join(ROOT, dir, file)
  } satisfies Manifest & { path: string }
}


describe("release.groups settings", () => {
  test("parses a list or { members } per group", () => {
    const s = parseSettingsYaml(`
release:
  groups:
    claude-code: [spec/claude-code, ts/claude-code, "@scope/x"]
    app:
      members:
        - app
        - app/src-tauri
`)
    expect(s.release?.groups).toEqual({
      "claude-code": ["spec/claude-code", "ts/claude-code", "@scope/x"],
      app: ["app", "app/src-tauri"]
    })
  })
})

describe("buildUnits", () => {
  const app = m("app", "app", "0.7.0")
  const tauri = m("app-tauri", "app/src-tauri", "0.1.0", "Cargo.toml")
  const lib = m("lib", "lib")
  const docs = m("docs", "docs", "")

  test("a group is one unit; other versioned manifests are units of their own", () => {
    const units = buildUnits([app, tauri, lib, docs], { app: ["app", "./app/src-tauri/"] }, ROOT)
    expect(units.map((u) => [u.name, u.members.map((x) => x.name)])).toEqual([
      ["app", ["app", "app-tauri"]],
      ["lib", ["lib"]]
    ])
  })

  test("members are matched by folder, manifest path or name", () => {
    const units = buildUnits([app, tauri, lib], { g: ["app/src-tauri/Cargo.toml", "lib"] }, ROOT)
    expect(units[0].members.map((x) => x.name)).toEqual(["app-tauri", "lib"])
  })

  test("an entry that matches nothing, or a manifest in two groups, is an error", () => {
    expect(() => buildUnits([app], { g: ["nope"] }, ROOT)).toThrow(/matches no versioned manifest/)
    expect(() => buildUnits([app], { a: ["app"], b: ["app"] }, ROOT)).toThrow(/two release groups/)
  })

  test("a drifted group is released from its highest member version", () => {
    const [unit] = buildUnits([app, tauri], { app: ["app", "app/src-tauri"] }, ROOT)
    expect(unitVersion(unit)).toBe("0.7.0")
  })
})

describe("a group in a real repo", () => {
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

  test("fixes a drift like app/package.json 0.7.0 vs app/src-tauri/Cargo.toml 0.1.0", async () => {
    await repo.commit("chore: init", {
      ".justactions.yml": "release:\n  groups:\n    app: [app, app/src-tauri]\n",
      "app/package.json": JSON.stringify({ name: "@std/app", version: "0.7.0" }, null, 2) + "\n",
      "app/src-tauri/Cargo.toml": '[package]\nname = "std-app"\nversion = "0.1.0"\nedition = "2021"\n'
    })
    await repo.git("push", "-q", "-u", "origin", "main")
    const sha = await repo.commit("fix(std-app): window size", { "app/src-tauri/src/main.rs": "fn main() {}\n" })

    const ctx = await loadReleaseContext(repo.dir)
    expect(unitsByNames(ctx, ["std-app"]).map((u) => u.name)).toEqual(["app"])
    const { plan } = planPush(ctx, [{ sha, message: "fix(std-app): window size", files: ["app/src-tauri/src/main.rs"] }], undefined)
    expect(plan.map((p) => [p.unit.name, p.from, p.version])).toEqual([["app", "0.7.0", "0.7.1"]])

    const tags = await applyRelease(plan, { dir: repo.dir, message: "chore[skip bump]: release app" })
    expect(tags.map((t) => t.name).sort()).toEqual(["@std/app@0.7.1", "std-app@0.7.1"])
    expect(JSON.parse(await readFile(join(repo.dir, "app/package.json"), "utf-8")).version).toBe("0.7.1")
    expect(await readFile(join(repo.dir, "app/src-tauri/Cargo.toml"), "utf-8")).toContain('version = "0.7.1"')
    const remote = await repo.git("ls-remote", "--tags", "origin")
    expect(remote).toContain("refs/tags/@std/app@0.7.1")
    expect(remote).toContain("refs/tags/std-app@0.7.1")
  })
})
