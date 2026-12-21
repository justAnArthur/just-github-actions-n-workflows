import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import cargo from "../src/manifests/adapters/cargo"
import { crateVersionExists, cratePublishOrder, type CargoMetadata } from "../src/crates"
import { PUBLISH_WORKFLOWS, planPublishes } from "../src/release"
import { loadWorkflows, planDispatch } from "../src/workflow-dispatch"

const pkg = (name: string, deps: [string, string | null, boolean][] = [], publish: string[] | null = null) => ({
  name, version: "0.2.0", manifest_path: `/ws/crates/${name}/Cargo.toml`, publish,
  dependencies: deps.map(([dep, kind, local]) => ({ name: dep, kind, req: "^0.2.0", ...(local ? { path: `/ws/crates/${dep}` } : {}) }))
})

describe("cratePublishOrder", () => {
  const metadata: CargoMetadata = {
    packages: [
      pkg("kit-claude-code", [["kit-process", null, true], ["serde", null, false], ["kit-test-util", "dev", true]]),
      pkg("kit-process", [["kit-log", null, true], ["kit-log-build", "build", true]]),
      pkg("kit-log"),
      pkg("kit-log-build"),
      pkg("kit-test-util", [], []),
      pkg("unrelated")
    ]
  }

  test("dependencies first; registry and dev-only path deps are left out", () => {
    expect(cratePublishOrder(metadata, "kit-claude-code").map((c) => c.name))
      .toEqual(["kit-log", "kit-log-build", "kit-process", "kit-claude-code"])
  })

  test("marks crates that can't go to crates.io", () => {
    const m: CargoMetadata = { packages: [pkg("a", [["b", null, true]]), pkg("b", [], [])] }
    expect(cratePublishOrder(m, "a")).toEqual([
      { name: "b", version: "0.2.0", publishable: false },
      { name: "a", version: "0.2.0", publishable: true }
    ])
  })

  test("a cycle or an unknown crate is an error", () => {
    expect(() => cratePublishOrder({ packages: [pkg("a", [["b", null, true]]), pkg("b", [["a", null, true]])] }, "a")).toThrow(/cycle/)
    expect(() => cratePublishOrder(metadata, "nope")).toThrow(/not in this cargo workspace/)
  })
})

describe("crateVersionExists", () => {
  const fake = (status: number) => (async () => new Response(null, { status })) as unknown as typeof fetch
  test("200 is published, 404 is not, anything else fails", async () => {
    expect(await crateVersionExists("a", "1.0.0", fake(200))).toBe(true)
    expect(await crateVersionExists("a", "1.0.0", fake(404))).toBe(false)
    await expect(crateVersionExists("a", "1.0.0", fake(503))).rejects.toThrow(/503/)
  })
})

describe("cargo crates target", () => {
  const toml = (publish: string) => `[package]\nname = "kit-x"\nversion = "0.1.0"\n${publish}\n`
  test("only an explicit publish = true or a list naming crates-io publishes to crates.io", async () => {
    expect((await cargo.parseManifest(toml("publish = true")))!.deployTargets).toEqual(["crates"])
    expect((await cargo.parseManifest(toml('publish = ["crates-io"]')))!.deployTargets).toEqual(["crates"])
    expect((await cargo.parseManifest(toml("")))!.deployTargets).toEqual([])
    expect((await cargo.parseManifest(toml("publish = false")))!.deployTargets).toEqual([])
  })
})

describe("publish plan", () => {
  test("each deploy target of a tag maps to its workflow", () => {
    expect(planPublishes([
      { name: "@k/kit-a@1.0.0", annotation: { deployTargets: ["npm"] } },
      { name: "kit-a@1.0.0", annotation: { deployTargets: ["crates"] } },
      { name: "a@1.0.0", annotation: { deployTargets: [] } }
    ])).toEqual([
      { tag: "@k/kit-a@1.0.0", target: "npm", workflow: "publish-npm-on-tag.yml" },
      { tag: "kit-a@1.0.0", target: "crates", workflow: "publish-crates-on-tag.yml" }
    ])
  })
})

describe("publish workflows", async () => {
  const dir = join(import.meta.dir, "../../workflows")
  const workflows = await loadWorkflows(dir)

  test("every publish workflow exists", () => {
    const files = workflows.map((w) => w.file)
    for (const file of Object.values(PUBLISH_WORKFLOWS)) expect(files).toContain(file)
  })

  test("crates, swift-mirror and npm are started by bump-version dispatch", () => {
    for (const file of ["publish-crates-on-tag.yml", "publish-swift-mirror-on-tag.yml", "publish-npm-on-tag.yml"]) {
      const w = workflows.find((x) => x.file === file)!
      expect(w.on.push).toBeUndefined()
      expect(planDispatch(w, "kit-a@1.0.0")).toEqual({ file, inputs: { tag: "kit-a@1.0.0" } })
      expect(w.on.workflow_dispatch.inputs.dry_run).toMatchObject({ type: "boolean", default: false })
    }
  })

  test("the maven stub is dispatched like the rest and only warns", () => {
    const w = workflows.find((x) => x.file === "publish-maven-central-on-tag.yml")!
    expect(planDispatch(w, "kit-a@1.0.0")).toEqual({ file: w.file, inputs: { tag: "kit-a@1.0.0" } })
    expect(readFileSync(join(dir, w.file), "utf-8")).not.toMatch(/\bexit 1\b/)
  })

  test("npm publishes with provenance only from a public repo", () => {
    const yml = readFileSync(join(dir, "publish-npm-on-tag.yml"), "utf-8")
    const doc = Bun.YAML.parse(yml) as any
    expect(doc.permissions["id-token"]).toBe("write")
    const steps = doc.jobs["publish-npm"].steps.map((s: any) => s.name)
    expect(steps).toContain("Check provenance")
    expect(yml).toContain("npm publish \"${args[@]}\"")
    expect(yml).toContain("--provenance")
    expect(yml).toContain("publishing without npm provenance")
  })

  test("the synced copy of publish-npm-on-tag matches its source", () => {
    expect(readFileSync(join(import.meta.dir, "../../.github/workflows/publish-npm-on-tag.yml"), "utf-8"))
      .toBe(readFileSync(join(dir, "publish-npm-on-tag.yml"), "utf-8"))
  })

  test("the swift mirror checks the mirror's visibility before pushing", () => {
    const yml = readFileSync(join(dir, "publish-swift-mirror-on-tag.yml"), "utf-8")
    expect(yml).toContain("SWIFT_MIRROR_VISIBILITY")
    expect(yml).toMatch(/git subtree split --prefix="\$DIR"/)
    expect(yml).toContain('"$split:refs/tags/$version"')
  })
})
