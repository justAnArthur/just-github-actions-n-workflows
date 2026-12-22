import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { WorkspacePackage } from "@justanarthur/just-github-actions-n-workflows-lib/manifests/workspace-packages"
import { buildOrder } from "../src/buildOrder"

type Manifest = Partial<Record<"dependencies" | "devDependencies" | "peerDependencies" | "optionalDependencies", Record<string, string>>>

const pkg = (name: string, manifest: Manifest = {}, build = true): WorkspacePackage => {
  const json = { name, ...(build && { scripts: { build: "x" } }), ...manifest }
  return { dir: name, content: JSON.stringify(json), pkg: json }
}

const specs = (...names: string[]) => Object.fromEntries(names.map((n) => [n, "workspace:*"]))
const on = (...names: string[]) => ({ dependencies: specs(...names) })
const dev = (...names: string[]) => ({ devDependencies: specs(...names) })

const names = (packages: WorkspacePackage[], target = packages[0]!) => buildOrder(packages, target).map((p) => p.pkg.name)

describe("buildOrder", () => {
  test("a chain builds from the far end", () => {
    expect(names([pkg("a", on("b")), pkg("b", on("c")), pkg("c")])).toEqual(["c", "b", "a"])
  })

  test("a diamond builds the shared package once, first", () => {
    expect(names([pkg("top", on("l", "r")), pkg("l", on("base")), pkg("r", on("base")), pkg("base")])).toEqual(["base", "l", "r", "top"])
  })

  test("a package without a build script is left out, its own dependencies still come first", () => {
    expect(names([pkg("top", on("mid")), pkg("mid", on("deep"), false), pkg("deep")])).toEqual(["deep", "top"])
    expect(names([pkg("top", on("mid"), false), pkg("mid", {}, false)])).toEqual([])
  })

  test("every dependency field counts, and an alias names its target", () => {
    const top = pkg("top", {
      dependencies: { alias: "workspace:@org/a@^" },
      devDependencies: { b: "workspace:^" },
      peerDependencies: { c: "workspace:~" },
      optionalDependencies: { d: "workspace:*" }
    })
    expect(names([top, pkg("@org/a"), pkg("b"), pkg("c"), pkg("d")])).toEqual(["@org/a", "b", "c", "d", "top"])
  })

  test("only workspace: specs and reachable packages are built", () => {
    expect(names([pkg("top", { dependencies: { a: "^1.0.0" } }), pkg("a"), pkg("unrelated")])).toEqual(["top"])
  })

  test("a dependency that is missing or ambiguous throws, naming it", () => {
    expect(() => names([pkg("top", on("gone"))])).toThrow("top depends on gone")
    expect(() => names([pkg("top", on("a")), pkg("a"), pkg("a")])).toThrow("more than one")
  })

  test("a devDependency that depends back on the package is not built for it, and is logged", () => {
    const core = pkg("core", dev("test-util"))
    const testUtil = pkg("test-util", on("core"))
    expect(names([core, testUtil])).toEqual(["core"])
    expect(names([core, testUtil], testUtil)).toEqual(["core", "test-util"])
    // through another package, and between two devDependencies
    expect(names([pkg("a", dev("b")), pkg("b", on("s")), pkg("s", on("a"), false)])).toEqual(["a"])
    expect(names([pkg("a", dev("b")), pkg("b", dev("a"))])).toEqual(["a"])

    const logged: string[] = []
    buildOrder([core, testUtil], core, (message) => logged.push(message))
    expect(logged).toEqual(["not building test-util for core: it is a devDependency that depends back on core"])
  })

  test("a devDependency that is also a dependency still counts as a cycle", () => {
    expect(() => names([pkg("a", { ...on("b"), ...dev("b") }), pkg("b", on("a"))])).toThrow("depend on each other")
  })

  test("a cycle between two built packages throws, naming them", () => {
    expect(() => names([pkg("a", on("b")), pkg("b", { peerDependencies: specs("a") })])).toThrow("b and a depend on each other")
    // through packages that are not built
    expect(() => names([pkg("t", on("s")), pkg("s", on("a", "b"), false), pkg("a", on("s")), pkg("b", on("s"))])).toThrow("depend on each other")
  })

  test("a cycle elsewhere doesn't hide the order between built packages", () => {
    // a needs b through s; b needs nothing
    expect(names([pkg("t", on("s")), pkg("s", on("a", "b"), false), pkg("a", on("s")), pkg("b")])).toEqual(["b", "a", "t"])
  })

  test("a cycle with one built package has an order", () => {
    expect(names([pkg("a", on("s")), pkg("s", on("a"), false)])).toEqual(["a"])
  })
})

// the action and the workflow's build step, run as CI runs them
describe("publish-npm-on-tag builds", () => {
  const repo = join(import.meta.dir, "../../..")
  const workflow = Bun.YAML.parse(readFileSync(join(repo, "workflows/publish-npm-on-tag.yml"), "utf-8")) as any
  const steps: { name: string; run?: string }[] = workflow.jobs["publish-npm"].steps
  const build = steps.find((s) => s.name === "Build the package and its workspace dependencies")!

  let root: string
  afterEach(() => rmSync(root, { recursive: true }))

  // each build fails unless what `needs` says is already built, then logs its name
  function fixture(packages: Record<string, { deps?: string[]; needs?: string[]; build?: string | false }>) {
    root = mkdtempSync(join(tmpdir(), "build-order-"))
    writeFileSync(join(root, "package.json"), JSON.stringify({ private: true, workspaces: ["packages/*"] }))
    for (const [name, { deps = [], needs = deps, build }] of Object.entries(packages)) {
      mkdirSync(join(root, "packages", name), { recursive: true })
      const script = build ?? [...needs.map((n) => `test -f ../${n}/dist`), `echo ${name} >> ../../log`, "touch dist"].join(" && ")
      writeFileSync(join(root, "packages", name, "package.json"), JSON.stringify({ name, ...(script && { scripts: { build: script } }), ...on(...deps) }))
    }
    expect(Bun.spawnSync(["bun", "install"], { cwd: root }).exitCode).toBe(0)
  }

  function publishBuild(target: string) {
    const output = join(root, "output")
    writeFileSync(output, "")
    const planned = Bun.spawnSync(["bun", "run", join(import.meta.dir, "../src/index.ts")], {
      env: { ...process.env, GITHUB_WORKSPACE: root, GITHUB_OUTPUT: output, PKG_DIR: `packages/${target}` }
    })
    expect(planned.exitCode).toBe(0)
    const text = readFileSync(output, "utf-8")
    const builds = text.match(/^builds<<EOF\n([\s\S]*?)\nEOF\n/)?.[1] ?? text.match(/^builds=(.*)$/m)![1]!
    return Bun.spawnSync(["bash", "-e", "-c", build.run!], { cwd: root, env: { ...process.env, BUILDS: builds } })
  }

  const log = () => readFileSync(join(root, "log"), "utf-8").trim().split("\n")

  test("builds dependencies first, through one without a build script", () => {
    // l reaches base only through mid, which has no build script
    fixture({
      top: { deps: ["l", "r"] },
      l: { deps: ["mid"], needs: ["base"] },
      r: { deps: ["base"] },
      mid: { deps: ["base"], build: false },
      base: {},
      other: {}
    })
    const result = publishBuild("top")
    expect(result.exitCode).toBe(0)
    expect(log()).toEqual(["base", "l", "r", "top"])
  })

  test("a failing dependency fails the run, is named, and stops it", () => {
    fixture({ top: { deps: ["mid"] }, mid: { deps: ["bad"] }, bad: { build: "exit 3" } })
    const result = publishBuild("top")
    expect(result.exitCode).toBe(1)
    expect(result.stdout.toString()).toContain("::error::the build of bad (packages/bad) failed")
    expect(result.stdout.toString()).not.toContain("build mid")
  })

  test("a package without workspace: dependencies needs no bun.lock", () => {
    fixture({ top: {} })
    rmSync(join(root, "bun.lock"), { force: true })
    expect(publishBuild("top").exitCode).toBe(0)
    expect(log()).toEqual(["top"])
  })

  test("nothing with a build script builds nothing", () => {
    fixture({ top: { deps: ["a"], build: false }, a: { build: false } })
    const result = publishBuild("top")
    expect(result.exitCode).toBe(0)
    expect(result.stdout.toString()).toContain("nothing to build")
  })

})
