import { describe, expect, test } from "bun:test"
import { join } from "node:path"
import cargo from "../src/manifests/adapters/cargo"
import npm from "../src/manifests/adapters/npm"
import { buildUnits, planCascade, planUnitRelease, rangeAdmits, rewriteRange, type LocatedManifest } from "../src/release"
import { SEMVER } from "../src/version/calculate-semver"

const ROOT = "/repo"
const m = (name: string, dir: string, version: string, file = "package.json", packageName?: string): LocatedManifest => ({
  name, version, priority: undefined, dockerfilePath: undefined, dockerContext: undefined,
  scopeAliases: [], deployTargets: [], path: join(ROOT, dir, file), packageName
})

describe("ranges", () => {
  test("workspace ranges that follow the workspace always admit", () => {
    expect(rangeAdmits("workspace:*", "9.0.0", "package.json")).toBe(true)
    expect(rangeAdmits("workspace:^", "9.0.0", "package.json")).toBe(true)
    expect(rangeAdmits("workspace:^0.1.0", "0.2.0", "package.json")).toBe(false)
  })

  test("npm and cargo semantics", () => {
    expect(rangeAdmits("^0.1.0", "0.1.5", "package.json")).toBe(true)
    expect(rangeAdmits("^0.1.0", "0.2.0", "package.json")).toBe(false)
    // a cargo requirement with no operator is a caret one
    expect(rangeAdmits("1.2", "1.9.0", "Cargo.toml")).toBe(true)
    expect(rangeAdmits("0.1", "0.2.0", "Cargo.toml")).toBe(false)
    expect(rangeAdmits(">=1.0, <2", "1.4.0", "Cargo.toml")).toBe(true)
    // a prerelease is admitted only by a range that names that prerelease line
    expect(rangeAdmits("^0.1.0", "0.1.1-canary.0", "package.json")).toBe(false)
  })

  test("non-version specs are never rewritten", () => {
    for (const r of ["file:../x", "link:../x", "npm:other@1", "latest", "git+https://x"]) {
      expect(rangeAdmits(r, "2.0.0", "package.json")).toBe(true)
    }
  })

  test("the rewritten range keeps its form", () => {
    expect(rewriteRange("^0.1.0", "0.2.0", "package.json")).toBe("^0.2.0")
    expect(rewriteRange("workspace:~1.2.0", "1.3.0", "package.json")).toBe("workspace:~1.3.0")
    expect(rewriteRange("0.1", "0.2.0", "Cargo.toml")).toBe("0.2.0")
    expect(rewriteRange("=0.1.0", "0.2.0", "Cargo.toml")).toBe("=0.2.0")
    expect(rewriteRange(">=1 <2", "2.0.0", "package.json")).toBe("^2.0.0")
  })
})

describe("planCascade", () => {
  const log = m("@k/kit-log", "ts/log", "0.1.0")
  const process = m("@k/kit-process", "ts/process", "0.3.0")
  const claude = m("@k/kit-claude-code", "ts/claude-code", "1.0.0")
  const loose = m("@k/kit-loose", "ts/loose", "1.0.0")
  const crateLog = m("kit-log-rs", "rust/log", "0.1.0", "Cargo.toml", "just-kit-log")
  const crateProcess = m("just-kit-process", "rust/process", "0.3.0", "Cargo.toml", "just-kit-process")
  const all = [log, process, claude, loose, crateLog, crateProcess]
  const units = buildUnits(all, {}, ROOT)
  const unit = (x: LocatedManifest) => units.find((u) => u.members.includes(x))!
  const deps = new Map([
    [process, [{ name: "@k/kit-log", range: "^0.1.0" }]],
    [claude, [{ name: "@k/kit-process", range: "^0.3.0" }]],
    [loose, [{ name: "@k/kit-log", range: "workspace:*" }]],
    // same name in another ecosystem: never mixed up
    [crateProcess, [{ name: "just-kit-log", range: "0.1" }, { name: "@k/kit-log", range: "0.1" }]]
  ])

  test("dependents whose range no longer admits the release follow at patch, transitively", () => {
    const { plan, updates } = planCascade([planUnitRelease(unit(log), SEMVER.MINOR, "stable", ["scope"])], units, deps, "stable")
    expect(plan.map((p) => [p.unit.name, p.version, p.reasons])).toEqual([
      ["@k/kit-log", "0.2.0", ["scope"]],
      ["@k/kit-process", "0.3.1", ["cascade"]],
    ])
    expect(updates.map((u) => [u.manifest.name, u.dependency, u.range])).toEqual([["@k/kit-process", "@k/kit-log", "^0.2.0"]])
  })

  test("a major release of a dependency reaches the dependents of its dependents", () => {
    const { plan } = planCascade([planUnitRelease(unit(process), SEMVER.MAJOR, "stable", ["scope"])], units, deps, "stable")
    expect(plan.map((p) => [p.unit.name, p.version])).toEqual([["@k/kit-process", "1.0.0"], ["@k/kit-claude-code", "1.0.1"]])
  })

  test("a range that still admits the version cascades nothing", () => {
    const { plan, updates } = planCascade([planUnitRelease(unit(log), SEMVER.PATCH, "stable", ["scope"])], units, deps, "stable")
    expect(plan).toHaveLength(1)
    expect(updates).toEqual([])
  })

  test("cargo dependents are matched by package name", () => {
    const { plan, updates } = planCascade([planUnitRelease(unit(crateLog), SEMVER.MINOR, "stable", ["scope"])], units, deps, "stable")
    expect(plan.map((p) => p.unit.name)).toEqual(["kit-log-rs", "just-kit-process"])
    expect(updates.map((u) => [u.dependency, u.range])).toEqual([["just-kit-log", "0.2.0"]])
  })

  test("a cascaded unit stays above its last stable release on a promotion", () => {
    const canary = m("@k/kit-process", "ts/process", "0.3.1-canary.0")
    const us = buildUnits([log, canary], {}, ROOT)
    const { plan } = planCascade(
      [planUnitRelease(us[0], SEMVER.MINOR, "stable", ["stable"])], us,
      new Map([[canary, [{ name: "@k/kit-log", range: "^0.1.0" }]]]), "stable",
      new Map([[us[1], "0.3.1"]])
    )
    expect(plan[1].version).toBe("0.3.2")
  })
})

describe("adapters rewrite dependency ranges", () => {
  test("npm: every dependency field, nothing else", () => {
    const pkg = JSON.stringify({ name: "a", version: "1.0.0", dependencies: { b: "^0.1.0", c: "^1.0.0" }, devDependencies: { b: "^0.1.0" } }, null, 2) + "\n"
    expect(npm.listDependencies!(pkg)).toEqual([
      { name: "b", range: "^0.1.0" }, { name: "c", range: "^1.0.0" }, { name: "b", range: "^0.1.0", dev: true }
    ])
    const out = JSON.parse(npm.setDependencyRange!(pkg, "b", "^0.2.0"))
    expect(out.dependencies).toEqual({ b: "^0.2.0", c: "^1.0.0" })
    expect(out.devDependencies).toEqual({ b: "^0.2.0" })
  })

  test("cargo: inline, plain, dotted-table, renamed and target dependencies; formatting kept", () => {
    const toml = [
      "[package]",
      'name = "just-kit-claude-code"',
      'version = "0.1.0" # kept',
      "",
      "[dependencies]",
      'just-kit-process = { path = "../process", version = "0.1" }  # local',
      'serde = "1"',
      'proc = { package = "just-kit-process", path = "../process", version = "=0.1.0" }',
      "",
      "[dev-dependencies.just-kit-process]",
      'path = "../process"',
      'version = "0.1"',
      "",
      "[target.'cfg(unix)'.dependencies]",
      'just-kit-process = "0.1"',
      ""
    ].join("\n")
    expect(cargo.listDependencies!(toml).filter((d) => d.name === "just-kit-process").map((d) => d.range))
      .toEqual(["0.1", "=0.1.0", "0.1", "0.1"])
    const out = cargo.setDependencyRange!(toml, "just-kit-process", "0.2.0")
    expect(out).toBe(toml
      .replace('path = "../process", version = "0.1" }  # local', 'path = "../process", version = "0.2.0" }  # local')
      .replace('version = "=0.1.0" }', 'version = "0.2.0" }')
      .replace('path = "../process"\nversion = "0.1"', 'path = "../process"\nversion = "0.2.0"')
      .replace('just-kit-process = "0.1"', 'just-kit-process = "0.2.0"'))
    expect(out).toContain('version = "0.1.0" # kept')
    expect(out).toContain('serde = "1"')
  })
})
