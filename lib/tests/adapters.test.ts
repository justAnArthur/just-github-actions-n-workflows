import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import capability from "../src/manifests/adapters/capability"
import gradle from "../src/manifests/adapters/gradle"
import swift from "../src/manifests/adapters/swift-version"
import { findManifests, updateManifest } from "../src/manifests"
import { discoverModules } from "../src/modules"

let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "adapters-")) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

async function put(path: string, content: string) {
  await mkdir(join(root, path, ".."), { recursive: true })
  await writeFile(join(root, path), content)
}

describe("capability.json", () => {
  const content = '{ "name": "claude-code", "version": "0.1.0", "languages": ["ts", "rust", "swift"] }\n'

  test("parses name and version; nothing to publish", async () => {
    expect(await capability.parseManifest(content)).toMatchObject({ name: "claude-code", version: "0.1.0", deployTargets: [] })
  })

  test("a file without a name is not a manifest", async () => {
    expect(await capability.parseManifest('{ "version": "1.0.0" }')).toBeNull()
  })

  test("sets the version and keeps the file's formatting", async () => {
    expect(await capability.setManifestVersion(content, "0.2.0-canary.0"))
      .toBe('{ "name": "claude-code", "version": "0.2.0-canary.0", "languages": ["ts", "rust", "swift"] }\n')
  })

  test("refuses a file with no version string", () => {
    expect(() => capability.setManifestVersion('{ "name": "x" }', "1.0.0")).toThrow(/version/)
  })
})

describe("Swift VERSION", () => {
  const pkg = '// swift-tools-version: 6.0\nimport PackageDescription\n\nlet package = Package(\n    name: "just-kit-swift",\n    products: []\n)\n'

  test("a VERSION next to Package.swift is the package's version", async () => {
    await put("swift/Package.swift", pkg)
    await put("swift/VERSION", "0.1.0\n")
    expect(await swift.parseManifest("0.1.0\n", join(root, "swift/VERSION")))
      .toMatchObject({ name: "just-kit-swift", version: "0.1.0", deployTargets: ["swift-mirror"] })
  })

  test("a VERSION without a Package.swift, or not semver, is skipped", async () => {
    await put("other/VERSION", "1.0.0\n")
    expect(await swift.parseManifest("1.0.0\n", join(root, "other/VERSION"))).toBeNull()
    await put("swift/Package.swift", pkg)
    expect(await swift.parseManifest("next\n", join(root, "swift/VERSION"))).toBeNull()
  })

  test("writes one line", async () => {
    expect(await swift.setManifestVersion("0.1.0\n", "0.2.0")).toBe("0.2.0\n")
  })
})

describe("gradle.properties", () => {
  const content = "# build\norg.gradle.jvmargs=-Xmx2g\ngroup = io.github.justanarthur\nversion = 0.3.0\njustactions.gitCommitScopeRelatedNames=jvm,kotlin\n"

  test("needs a version= line", async () => {
    expect(await gradle.parseManifest("org.gradle.jvmargs=-Xmx2g\nmod_version=1.0.0\n", join(root, "x/gradle.properties"))).toBeNull()
  })

  test("is named by justactions.name, rootProject.name, then the folder", async () => {
    await put("jvm/settings.gradle.kts", 'rootProject.name = "kit-process"\n')
    expect(await gradle.parseManifest(content, join(root, "jvm/gradle.properties")))
      .toMatchObject({ name: "kit-process", version: "0.3.0", scopeAliases: ["jvm", "kotlin"], deployTargets: [] })
    expect((await gradle.parseManifest(`justactions.name=custom\n${content}`, join(root, "jvm/gradle.properties")))?.name).toBe("custom")
    expect((await gradle.parseManifest(content, join(root, "lib/gradle.properties")))?.name).toBe("lib")
  })

  test("changes only the version line", async () => {
    expect(await gradle.setManifestVersion(content, "0.4.0")).toBe(content.replace("version = 0.3.0", "version = 0.4.0"))
  })
})

describe("discovery with the new adapters", () => {
  test("finds and updates capability, Swift and Gradle manifests", async () => {
    await put("spec/claude-code/capability.json", '{ "name": "claude-code", "version": "0.1.0", "languages": [] }\n')
    await put("swift/Package.swift", 'let package = Package(name: "just-kit-swift")\n')
    await put("swift/VERSION", "0.1.0\n")
    await put("jvm/gradle.properties", "version=0.1.0\n")
    await put("docs/VERSION", "3\n")

    const modules = await discoverModules(root)
    expect(modules.map((m) => [m.name, m.manifestType]).sort()).toEqual([
      ["claude-code", "capability"], ["just-kit-swift", "swift"], ["jvm", "gradle"]
    ])

    for (const m of await findManifests(root)) await updateManifest(m.path, "0.2.0")
    expect(await readFile(join(root, "swift/VERSION"), "utf-8")).toBe("0.2.0\n")
    expect(JSON.parse(await readFile(join(root, "spec/claude-code/capability.json"), "utf-8")).version).toBe("0.2.0")
    expect(await readFile(join(root, "jvm/gradle.properties"), "utf-8")).toBe("version=0.2.0\n")
  })
})
