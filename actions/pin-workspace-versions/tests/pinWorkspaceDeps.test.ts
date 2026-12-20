import { describe, expect, test } from "bun:test"
import { pinWorkspaceDeps } from "../src/pinWorkspaceDeps"

const versions = new Map([
  ["@org/lib", "1.2.3"],
  ["@org/other", "0.4.0-canary.1"]
])

const pin = (deps: Record<string, string>) => {
  const pkg = { dependencies: { ...deps } }
  const rewrites = pinWorkspaceDeps(pkg, versions)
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
    const pkg = { devDependencies: { x: "workspace:plain@*" } }
    pinWorkspaceDeps(pkg, new Map([["plain", "2.0.0"]]))
    expect(pkg.devDependencies.x).toBe("npm:plain@2.0.0")
  })

  test("covers every dependency field", () => {
    const pkg = {
      devDependencies: { "@org/lib": "workspace:*" },
      peerDependencies: { "@org/lib": "workspace:^" },
      optionalDependencies: { "@org/lib": "workspace:~" }
    }
    expect(pinWorkspaceDeps(pkg, versions)).toHaveLength(3)
    expect(pkg.peerDependencies["@org/lib"]).toBe("^1.2.3")
  })

  test("a workspace dependency with no sibling throws, naming it", () => {
    expect(() => pin({ "@org/missing": "workspace:*" })).toThrow("@org/missing")
    expect(() => pin({ alias: "workspace:@org/missing@*" })).toThrow("@org/missing")
  })

  test("nothing to rewrite leaves the manifest alone", () => {
    expect(pin({ a: "^1.0.0" })).toEqual({ deps: { a: "^1.0.0" }, rewrites: [] })
  })
})
