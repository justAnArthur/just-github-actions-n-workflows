import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import type { Manifest } from "../src/manifests"
import { buildUnits, detectUnitBumps, loadReleaseContext, ownerOf, planPush, applyRelease, unitVersion, unitsByNames, type CommitRecord, type LocatedManifest } from "../src/release"
import { parseSettingsYaml } from "../src/settings"
import { SEMVER } from "../src/version/calculate-semver"
import { makeRepo } from "./support/git-repo"

const ROOT = "/repo"

function m(name: string, dir: string, version: string | undefined = "1.0.0", file = "package.json", scopeAliases: string[] = []): LocatedManifest {
  return {
    name, version: version as string, priority: undefined, dockerfilePath: undefined, dockerContext: undefined,
    scopeAliases, deployTargets: [], path: join(ROOT, dir, file)
  } satisfies Manifest & { path: string }
}

const commit = (message: string, ...files: string[]): CommitRecord => ({ message, files })

describe("release.groups settings", () => {
  test("parses a list or { members } per group, and path_detection", () => {
    const s = parseSettingsYaml(`
release:
  path_detection: all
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
    expect(s.release?.path_detection).toBe("all")
  })

  test("rejects an unknown path_detection", () => {
    expect(() => parseSettingsYaml("release:\n  path_detection: sometimes\n")).toThrow(/path_detection/)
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

describe("path detection", () => {
  const spec = m("claude-code", "spec/claude-code", "0.1.0", "capability.json")
  const ts = m("@justanarthur/kit-claude-code", "ts/claude-code", "0.1.0")
  const crate = m("just-kit-claude-code", "rust/crates/claude-code", "0.1.0", "Cargo.toml")
  const root = m("just-kit", "", "")
  const other = m("@justanarthur/kit-process", "ts/process", "0.3.0")
  const all = [spec, ts, crate, root, other]
  const groups = { "claude-code": ["spec/claude-code", "ts/claude-code", "rust/crates/claude-code"] }
  const units = buildUnits(all, groups, ROOT)
  const group = units.find((u) => u.name === "claude-code")!
  const process = units.find((u) => u.name === "@justanarthur/kit-process")!

  test("the deepest manifest folder owns a file", () => {
    expect(ownerOf("ts/claude-code/src/index.ts", all, ROOT)).toBe(ts)
    expect(ownerOf("README.md", all, ROOT)).toBe(root)
    expect(ownerOf("ts/claude-codex/a.ts", all, ROOT)).toBe(root)
  })

  test("a change under a member bumps the group without a scope, at the commit's level", () => {
    const { bumps, reasons } = detectUnitBumps([commit("feat: stream events", "ts/claude-code/src/a.ts")], all, units, { rootDir: ROOT })
    expect(bumps.get(group)).toBe(SEMVER.MINOR)
    expect([...reasons.get(group)!]).toEqual(["path"])
  })

  test("a wrong scope still bumps by path; a scope naming another package gives patch", () => {
    expect(detectUnitBumps([commit("fix(claude): typo", "spec/claude-code/README.md")], all, units, { rootDir: ROOT }).bumps.get(group)).toBe(SEMVER.PATCH)
    const r = detectUnitBumps([commit("feat(@justanarthur/kit-process): x", "ts/process/a.ts", "rust/crates/claude-code/src/lib.rs")], all, units, { rootDir: ROOT })
    expect(r.bumps.get(process)).toBe(SEMVER.MINOR)
    expect(r.bumps.get(group)).toBe(SEMVER.PATCH)
  })

  test("a scope naming any member bumps the whole group, as before", () => {
    const { bumps } = detectUnitBumps([commit("feat(just-kit-claude-code): x")], all, units, { rootDir: ROOT })
    expect(bumps.get(group)).toBe(SEMVER.MINOR)
  })

  test("by default only groups are path-detected: plain packages keep scope-only bumps", () => {
    const { bumps } = detectUnitBumps([commit("feat: x", "ts/process/a.ts")], all, units, { rootDir: ROOT })
    expect(bumps.size).toBe(0)
    const on = detectUnitBumps([commit("feat: x", "ts/process/a.ts")], all, units, { rootDir: ROOT, pathDetection: "all" })
    expect(on.bumps.get(process)).toBe(SEMVER.MINOR)
  })

  test("off turns path detection off, and [skip bump] commits count for nothing", () => {
    expect(detectUnitBumps([commit("feat: x", "ts/claude-code/a.ts")], all, units, { rootDir: ROOT, pathDetection: "off" }).bumps.size).toBe(0)
    expect(detectUnitBumps([commit("chore[skip bump]: versions", "ts/claude-code/package.json")], all, units, { rootDir: ROOT }).bumps.size).toBe(0)
  })

  test("a file of an unversioned package nested in a member is that package's", () => {
    const nestedDocs = m("docs", "ts/claude-code/docs", "")
    const withDocs = [...all, nestedDocs]
    const u = buildUnits(withDocs, groups, ROOT)
    expect(detectUnitBumps([commit("docs: x", "ts/claude-code/docs/a.md")], withDocs, u, { rootDir: ROOT }).bumps.size).toBe(0)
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
    const sha = await repo.commit("fix(tauri): window size", { "app/src-tauri/src/main.rs": "fn main() {}\n" })

    const ctx = await loadReleaseContext(repo.dir)
    expect(unitsByNames(ctx, ["std-app"]).map((u) => u.name)).toEqual(["app"])
    const { plan } = planPush(ctx, [{ sha, message: "fix(tauri): window size", files: ["app/src-tauri/src/main.rs"] }], undefined)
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
