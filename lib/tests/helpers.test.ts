import { describe, expect, test } from "bun:test"
import { manifestNameToImageName } from "../src/ghcr/delete-canary-images"
import { cleanTagRef, isPrerelease, moduleFromTag, prereleaseChannel, versionFromTag } from "../src/git/tag-utils"

describe("manifestNameToImageName", () => {
  test("strips @ prefix and replaces /", () => {
    expect(manifestNameToImageName("@camasys/backend_core")).toBe("camasys-backend_core")
  })

  test("returns empty for empty input", () => {
    expect(manifestNameToImageName("")).toBe("")
  })
})

describe("tag-utils", () => {
  test("versionFromTag extracts version", () => {
    expect(versionFromTag("@scope/pkg@1.2.3")).toBe("1.2.3")
  })

  test("moduleFromTag extracts module", () => {
    expect(moduleFromTag("@scope/pkg@1.2.3")).toBe("@scope/pkg")
  })

  test("isPrerelease detects canary", () => {
    expect(isPrerelease("1.0.0-canary.0")).toBe(true)
  })

  test("isPrerelease detects beta", () => {
    expect(isPrerelease("1.0.0-beta.1")).toBe(true)
  })

  test("isPrerelease returns false for stable", () => {
    expect(isPrerelease("1.0.0")).toBe(false)
  })

  test("cleanTagRef strips refs/tags/", () => {
    expect(cleanTagRef("refs/tags/v1.0.0")).toBe("v1.0.0")
  })
})


describe("prerelease channels", () => {
  test("any channel name is a prerelease, not only canary/rc/alpha/beta", () => {
    expect(isPrerelease("1.0.0-next.3")).toBe(true)
    expect(prereleaseChannel("1.0.0-next.3")).toBe("next")
    expect(prereleaseChannel("2.0.0-preview.1")).toBe("preview")
    expect(prereleaseChannel("1.0.0-rc1")).toBe("rc")
    expect(prereleaseChannel("1.0.0-Beta.1")).toBe("beta")
  })

  test("a numeric prerelease is still not latest", () => {
    expect(isPrerelease("1.0.0-0.3")).toBe(true)
    expect(prereleaseChannel("1.0.0-0.3")).toBe("prerelease")
  })

  test("stable versions have no channel", () => {
    expect(isPrerelease("1.0.0")).toBe(false)
    expect(isPrerelease("v1.0.0+build.5")).toBe(false)
    expect(prereleaseChannel("1.0.0")).toBeUndefined()
  })
})
