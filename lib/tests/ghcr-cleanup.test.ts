import { afterEach, describe, expect, test } from "bun:test"
import { parseSettingsYaml } from "../src/settings"
import { deleteImagesWithTagPrefix, assertRetainedImagesExist, deletePrereleaseImages, isCleanupTag, manifestNameToImageName, retainedTags } from "../src/ghcr/delete-canary-images"

describe("isCleanupTag", () => {
  test("matches the promoted channel only", () => {
    expect(isCleanupTag("5.2.0-canary.3", { channel: "canary" })).toBe(true)
    expect(isCleanupTag("6.0.0-beta.4", { channel: "canary" })).toBe(false)
    expect(isCleanupTag("5.2.0-rc.1", { channel: "canary" })).toBe(false)
    expect(isCleanupTag("6.0.0-beta.4", { channel: "beta" })).toBe(true)
  })

  test("never matches stable, non-semver or preview tags", () => {
    expect(isCleanupTag("5.2.0", { channel: "canary" })).toBe(false)
    expect(isCleanupTag("latest", { channel: "canary" })).toBe(false)
    expect(isCleanupTag("pr-12-abcdef12", { channel: "canary" })).toBe(false)
  })

  test("limits to the major when given", () => {
    expect(isCleanupTag("5.2.0-beta.1", { channel: "beta", major: 5 })).toBe(true)
    expect(isCleanupTag("6.0.0-beta.4", { channel: "beta", major: 5 })).toBe(false)
  })
})

describe("deletePrereleaseImages", () => {
  const realFetch = globalThis.fetch
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  test("deletes only same-channel, same-major versions", async () => {
    const versions = [
      { id: 1, name: "a", metadata: { container: { tags: ["5.1.0-canary.0"] } } },
      { id: 2, name: "b", metadata: { container: { tags: ["5.1.0-canary.1"] } } },
      { id: 3, name: "c", metadata: { container: { tags: ["6.0.0-beta.4"] } } },
      { id: 4, name: "d", metadata: { container: { tags: ["6.0.0-canary.2"] } } },
      { id: 5, name: "e", metadata: { container: { tags: ["5.0.0"] } } },
      { id: 6, name: "f", metadata: { container: { tags: [] } } },
      { id: 7, name: "g", metadata: { container: { tags: ["5.1.0-canary.2", "5.1.0"] } } },
      { id: 8, name: "h", metadata: { container: { tags: ["buildcache"] } } }
    ]
    const deleted: string[] = []
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (init?.method === "DELETE") {
        deleted.push(url.split("/").pop()!)
        return new Response(null, { status: 204 })
      }
      return Response.json(versions)
    }) as typeof fetch

    const count = await deletePrereleaseImages("utegsk", "camasys/camasys-backend", "t", { channel: "canary", major: 5 })

    expect(count).toBe(2)
    expect(deleted).toEqual(["1", "2"])
  })
})

describe("retained images", () => {
  const realFetch = globalThis.fetch
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  test("retainedTags picks the entries of one image", () => {
    const retain = ["ctl:1.0.0-rc.48", "ctl-extra:1.0.0-rc.1", "app:1.0.0-rc.27"]
    expect(retainedTags(retain, "ctl")).toEqual(["1.0.0-rc.48"])
    expect(retainedTags(undefined, "ctl")).toEqual([])
  })

  test("a version carrying a retained tag survives the promotion cleanup", async () => {
    const versions = [
      { id: 1, name: "a", metadata: { container: { tags: ["1.0.0-rc.48"] } } },
      { id: 2, name: "b", metadata: { container: { tags: ["1.0.0-rc.49"] } } },
      { id: 3, name: "c", metadata: { container: { tags: ["1.0.0-rc.27", "1.0.0-rc.50"] } } }
    ]
    const deleted: string[] = []
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (init?.method === "DELETE") {
        deleted.push(url.split("/").pop()!)
        return new Response(null, { status: 204 })
      }
      return Response.json(versions)
    }) as typeof fetch

    const count = await deletePrereleaseImages("o", "r/ctl", "t", {
      channel: "rc",
      major: 1,
      retain: ["1.0.0-rc.48", "1.0.0-rc.27"]
    })

    expect(count).toBe(1)
    expect(deleted).toEqual(["2"])
  })
})

describe("release.retain end to end", () => {
  const realFetch = globalThis.fetch
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  test("a retained rc image from .justactions.yml survives the promotion cleanup", async () => {
    const settings = parseSettingsYaml("release:\n  retain:\n    - just-agents-controller:1.0.0-rc.48\n")
    const imageName = manifestNameToImageName("@just-agents/controller")
    const versions = [
      { id: 1, name: "a", metadata: { container: { tags: ["1.0.0-rc.48"] } } },
      { id: 2, name: "b", metadata: { container: { tags: ["1.0.0-rc.49"] } } }
    ]
    const deleted: string[] = []
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (init?.method === "DELETE") {
        deleted.push(url.split("/").pop()!)
        return new Response(null, { status: 204 })
      }
      return Response.json(versions)
    }) as typeof fetch

    await deletePrereleaseImages("o", `r/${imageName}`, "t", {
      channel: "rc",
      major: 1,
      retain: retainedTags(settings.release?.retain, imageName)
    })

    expect(deleted).toEqual(["2"])
  })

  test("an entry for an image no manifest builds throws, naming the valid ones", () => {
    expect(() => assertRetainedImagesExist(["ghost:1.0.0-rc.1"], ["@just-agents/controller"])).toThrow("just-agents-controller")
    expect(() => assertRetainedImagesExist(["just-agents-controller:1.0.0-rc.1"], ["@just-agents/controller"])).not.toThrow()
  })
})

describe("deleteImagesWithTagPrefix", () => {
  const realFetch = globalThis.fetch
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  test("deletes the pull request's images, never the build caches", async () => {
    const versions = [
      { id: 1, name: "a", metadata: { container: { tags: ["pr-12-0123abcd"] } } },
      { id: 2, name: "b", metadata: { container: { tags: ["pr-120-0123abcd"] } } },
      { id: 3, name: "c", metadata: { container: { tags: ["buildcache"] } } },
      { id: 4, name: "d", metadata: { container: { tags: ["buildcache-preview"] } } },
      { id: 5, name: "e", metadata: { container: { tags: ["pr-12-89abcdef", "buildcache-preview"] } } },
      { id: 6, name: "f", metadata: { container: { tags: [] } } }
    ]
    const deleted: string[] = []
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (init?.method === "DELETE") {
        deleted.push(url.split("/").pop()!)
        return new Response(null, { status: 204 })
      }
      return Response.json(versions)
    }) as typeof fetch

    expect(await deleteImagesWithTagPrefix("o", "r/scope-backend", "pr-12-", "t")).toBe(1)
    expect(deleted).toEqual(["1"])
  })
})
