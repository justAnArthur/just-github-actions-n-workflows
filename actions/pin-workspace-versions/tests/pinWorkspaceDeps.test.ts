import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, test } from "bun:test"
import { indexWorkspace, pinWorkspaceDeps } from "../src/pinWorkspaceDeps"

const index = indexWorkspace([
  { name: "@org/lib", version: "1.2.3" },
  { name: "@org/other", version: "0.4.0-canary.1" },
  { name: "@org/unversioned" }
])

const pin = (deps: Record<string, string>) => {
  const pkg = { dependencies: { ...deps } }
  const rewrites = pinWorkspaceDeps(pkg, index)
  return { deps: pkg.dependencies, rewrites }
}

describe("pinWorkspaceDeps", () => {
  test("pins star, caret, tilde and a concrete range", () => {
    const { deps } = pin({
      "@org/lib": "workspace:*",
      "@org/other": "workspace:^",
      a: "1.0.0"
    })
    expect(deps).toEqual({ "@org/lib": "1.2.3", "@org/other": "^0.4.0-canary.1", a: "1.0.0" })
    expect(pin({ "@org/lib": "workspace:~" }).deps["@org/lib"]).toBe("~1.2.3")
    expect(pin({ "@org/lib": "workspace:^1.0.0" }).deps["@org/lib"]).toBe("^1.0.0")
  })

  test("an alias spec becomes npm:<target>@<version>", () => {
    const { deps } = pin({
      "my-alias": "workspace:@org/lib@*",
      "caret-alias": "workspace:@org/lib@^",
      "tilde-alias": "workspace:@org/other@~",
      "kept-range": "workspace:@org/lib@^1.0.0"
    })
    expect(deps).toEqual({
      "my-alias": "npm:@org/lib@1.2.3",
      "caret-alias": "npm:@org/lib@^1.2.3",
      "tilde-alias": "npm:@org/other@~0.4.0-canary.1",
      "kept-range": "npm:@org/lib@^1.0.0"
    })
  })

  test("an unscoped alias target works", () => {
    const pkg = { dependencies: { x: "workspace:plain@*" } }
    pinWorkspaceDeps(pkg, indexWorkspace([{ name: "plain", version: "2.0.0" }]))
    expect(pkg.dependencies.x).toBe("npm:plain@2.0.0")
  })

  test("covers every dependency field", () => {
    const pkg = {
      dependencies: { "@org/lib": "workspace:*" },
      peerDependencies: { "@org/lib": "workspace:^" },
      optionalDependencies: { "@org/lib": "workspace:~" }
    }
    expect(pinWorkspaceDeps(pkg, index)).toHaveLength(3)
    expect(pkg.peerDependencies["@org/lib"]).toBe("^1.2.3")
  })

  test("a workspace dependency with no sibling throws, naming it", () => {
    expect(() => pin({ "@org/missing": "workspace:*" })).toThrow("@org/missing")
    expect(() => pin({ alias: "workspace:@org/missing@*" })).toThrow("@org/missing")
  })

  test("devDependencies are left as written, even an unresolvable one", () => {
    const pkg = { devDependencies: { "@org/lib": "workspace:*", "@org/missing": "workspace:*" } }
    expect(pinWorkspaceDeps(pkg, index)).toEqual([])
    expect(pkg.devDependencies).toEqual({ "@org/lib": "workspace:*", "@org/missing": "workspace:*" })
  })

  test("a sibling with no version fails saying so, not 'not found'", () => {
    expect(() => pin({ "@org/unversioned": "workspace:*" })).toThrow("@org/unversioned has no version")
    expect(() => pin({ a: "workspace:@org/unversioned@^" })).toThrow("@org/unversioned has no version")
  })

  test("nothing to rewrite leaves the manifest alone", () => {
    expect(pin({ a: "^1.0.0" })).toEqual({ deps: { a: "^1.0.0" }, rewrites: [] })
  })
})

describe("indexWorkspace", () => {
  test("indexes versioned packages only, so an unversioned twin doesn't clash", () => {
    const { versions, unversioned } = indexWorkspace([
      { name: "a", version: "1.0.0" },
      { name: "b" },
      { version: "9.9.9" }
    ])
    expect([...versions]).toEqual([["a", "1.0.0"]])
    expect([...unversioned]).toEqual(["b"])
    expect(() => indexWorkspace([{ name: "a", version: "1.0.0" }, { name: "a" }])).not.toThrow()
  })

  test("a name shared by two versioned packages fails only a dependency that needs it", () => {
    const dup = indexWorkspace([
      { name: "a", version: "1.0.0" },
      { name: "a", version: "2.0.0" },
      { name: "b", version: "1.0.0" }
    ])
    expect([...dup.duplicates]).toEqual(["a"])
    expect(() => pinWorkspaceDeps({ dependencies: { a: "workspace:*" } }, dup)).toThrow("more than one workspace package is named a")
    expect(() => pinWorkspaceDeps({ dependencies: { x: "workspace:a@*" } }, dup)).toThrow("named a")
    const pkg = { dependencies: { b: "workspace:*" } }
    pinWorkspaceDeps(pkg, dup)
    expect(pkg.dependencies.b).toBe("1.0.0")
  })
})

// without a version setup-bun reads the consumer's package.json
test.each(["pin-workspace-versions", "resolve-build-order"])("%s runs on its own bun, not the consumer's", (name) => {
  const action = Bun.YAML.parse(readFileSync(join(import.meta.dir, "../..", name, "action.yml"), "utf-8")) as any
  const bun = action.runs.steps.find((s: any) => s.uses?.startsWith("oven-sh/setup-bun@"))
  expect(Object.keys(bun.with)).toEqual(["bun-version"])
  expect(Bun.semver.satisfies(bun.with["bun-version"], ">=1.3.6")).toBe(true)
})
