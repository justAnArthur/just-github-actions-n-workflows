import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { exec } from "../src/exec"
import { makeRepo } from "./support/git-repo"

const WORKFLOWS = join(import.meta.dir, "../../workflows")
const ACTIONS = join(import.meta.dir, "../../actions")
const load = (file: string) => Bun.YAML.parse(readFileSync(join(WORKFLOWS, file), "utf-8")) as any
const npmStep = (which: string | ((s: any) => boolean)) => {
  const steps: any[] = load("publish-npm-on-tag.yml").jobs["publish-npm"].steps
  const step = steps.find(typeof which === "string" ? (s) => s.name === which : which)
  if (!step) throw new Error(`no such step in publish-npm-on-tag.yml: ${String(which)}`)
  return step
}
const uses = (step: any, action: string) => typeof step.uses === "string" && step.uses.includes(`/actions/${action}@`)

// each publish workflow runs for every release tag; it must decide from the tag's
// annotation whether the tag is its kind before fetching anything, with credentials
describe("publish workflows decide the skip before fetching", () => {
  const cases: [string, string, string][] = [
    ["publish-crates-on-tag.yml", "publish-crates", "publish_crates"],
    ["publish-swift-mirror-on-tag.yml", "publish-swift-mirror", "publish_swift_mirror"],
    ["publish-npm-on-tag.yml", "resolve-meta", "publish_npm"],
    ["deploy-vercel-on-tag.yml", "resolve-meta", "publish_vercel"]
  ]

  for (const [file, job, flag] of cases) {
    test(file, () => {
      const steps: any[] = load(file).jobs[job].steps
      const checkout = steps.findIndex((s) => s.uses?.startsWith("actions/checkout@"))
      const meta = steps.findIndex((s) => uses(s, "resolve-tag-meta"))
      const firstFetch = steps.findIndex((s) => uses(s, "fetch-tags"))
      expect(checkout).toBeGreaterThanOrEqual(0)
      // the checkout keeps the job's credentials, so a private repo can be fetched
      expect(steps[checkout].with?.["persist-credentials"]).toBeUndefined()
      expect(meta).toBeGreaterThan(checkout)
      if (firstFetch !== -1) {
        expect(firstFetch).toBeGreaterThan(meta)
        expect(String(steps[firstFetch].if)).toContain(`${flag} == 'true'`)
      }
      // a log line says why a tag of another kind is skipped
      const skip = steps.find((s) => String(s.if ?? "").includes(`${flag} != 'true'`))
      expect(skip?.run).toContain("nothing to")
      // in a publishing job, nothing after the skip runs without the flag
      if (job !== "resolve-meta") {
        for (const s of steps.slice(meta + 1).filter((s) => s !== skip)) {
          expect(String(s.if ?? "")).toContain(`${flag} == 'true'`)
        }
      }
    })
  }

  test("npm and crates skip a tag whose package isn't found here instead of failing", () => {
    const npm = load("publish-npm-on-tag.yml").jobs["publish-npm"].steps
    const crates = load("publish-crates-on-tag.yml").jobs["publish-crates"].steps
    for (const steps of [npm, crates]) {
      expect(steps.find((s: any) => uses(s, "resolve-package-dir")).with.if_missing).toBe("skip")
    }
    const decide = npm.findIndex((s: any) => s.id === "go")
    for (const s of npm.slice(decide + 1)) expect(String(s.if)).toContain("steps.go.outputs.publish == 'true'")
    for (const s of crates.filter((s: any) => s.uses?.includes("publish-crates@") || s.uses?.includes("rust-toolchain"))) {
      expect(String(s.if)).toContain("steps.pkg.outputs.found == 'true'")
    }
  })

  test("npm publishes a bun-packed tarball with npm and the token's .npmrc, never bun publish", () => {
    const yml = readFileSync(join(WORKFLOWS, "publish-npm-on-tag.yml"), "utf-8")
    const step = npmStep("Publish to npm")
    expect(step.run).toContain("bun pm pack --destination")
    expect(step.run).toContain('npm publish "${args[@]}"')
    expect(step.run).toMatch(/EOTP.*bypass two-factor authentication/s)
    expect(yml).not.toMatch(/^\s+bun publish/m)
  })

  test("npm publishes to the package's publishConfig registry, GitHub Packages with the job token", () => {
    const wf = load("publish-npm-on-tag.yml")
    const registry = npmStep("Resolve registry")
    expect(registry.run).toContain("cfg.registry")
    expect(registry.run).toContain("cfg.access")
    expect(registry.run).toContain("https://npm.pkg.github.com")
    expect(registry.run).toMatch(/npmjs.*then access=public; else access=""/s)

    // node comes before install and build, with no .npmrc of its own for bun to read
    const node = npmStep((s: any) => s.uses?.startsWith("actions/setup-node@"))
    expect(node.with["node-version"]).toBe(24)
    expect(node.with["registry-url"]).toBeUndefined()
    const names = wf.jobs["publish-npm"].steps.map((s: any) => s.name)
    expect(names.indexOf("Setup Node")).toBeLessThan(names.indexOf("Install dependencies"))

    const publish = npmStep("Publish to npm")
    // the token reaches npm through a userconfig of the publish step's own
    expect(publish.run).toContain('export NPM_CONFIG_USERCONFIG="$RUNNER_TEMP/publish.npmrc"')
    expect(publish.run).toContain('echo "//${REGISTRY#*://}/:_authToken=\\${NODE_AUTH_TOKEN}" > "$NPM_CONFIG_USERCONFIG"')
    expect(publish.run.indexOf("NPM_CONFIG_USERCONFIG")).toBeLessThan(publish.run.indexOf("npm view"))
    expect(publish.env.NODE_AUTH_TOKEN).toBe("${{ steps.registry.outputs.github == 'true' && github.token || secrets.NPM_TOKEN }}")
    // --access only when there is one: publishConfig's, or npmjs's public
    expect(publish.run).toContain('[[ -n "$ACCESS" ]] && args+=(--access "$ACCESS")')
    expect(publish.run).not.toContain("--access public")
    expect(publish.run).toContain('--tag "$NPM_TAG"')
    // the already-published check fails on anything but an empty answer or E404
    expect(publish.run).toContain('grep -q "E404"')
    expect(publish.run).not.toMatch(/npm view[^\n]*\|\| true/)
    // a missing token names the secret; an already-published version is skipped with a log line
    expect(publish.run).toContain("set the NPM_TOKEN secret")
    expect(publish.run).toContain('npm view "$PKG_NAME@$PKG_VERSION"')
    expect(publish.run).toContain("is already published")

    expect(wf.permissions.packages).toBe("write")
    expect(wf.on.workflow_call.secrets.NPM_TOKEN.required).toBe(false)
  })

  test("npm provenance is for npmjs from a public repository only", () => {
    const provenance = npmStep("Check provenance")
    expect(provenance.env.NPMJS).toBe("${{ steps.registry.outputs.npmjs }}")
    expect(provenance.run).toMatch(/NPMJS.*!= "true".*enabled=false.*exit 0/s)
  })

  // what gets built, and in what order, is resolve-build-order's to test
  test("npm builds what resolve-build-order lists with bun run build, and a failing build fails the run", () => {
    const steps: any[] = load("publish-npm-on-tag.yml").jobs["publish-npm"].steps
    const bun = steps.find((s) => s.uses?.startsWith("oven-sh/setup-bun@"))
    expect(bun.with["bun-version-file"]).toBe("package.json")
    expect(steps.indexOf(bun)).toBeLessThan(steps.findIndex((s) => s.name === "Install dependencies"))
    // the toolkit's actions run on their own bun, so the repo's bun is set up after them;
    // the order is read before the pin action rewrites the workspace: specs
    const order = steps.findIndex((s) => uses(s, "resolve-build-order"))
    const pin = steps.findIndex((s) => uses(s, "pin-workspace-versions"))
    expect(order).toBeGreaterThan(-1)
    expect(order).toBeLessThan(pin)
    expect(pin).toBeLessThan(steps.indexOf(bun))
    const build = npmStep((s: any) => s.name?.startsWith("Build"))
    expect(build.env.BUILDS).toBe("${{ steps.build_order.outputs.builds }}")
    expect(build.run).toContain("bun run build")
    expect(build.run).not.toMatch(/2>\/dev\/null|\|\| echo|--silent/)
  })

  test("npm creates the GitHub release only for a tag without a docker target", () => {
    const steps: any[] = load("publish-npm-on-tag.yml").jobs["publish-npm"].steps
    const release = steps.find((s) => s.uses?.startsWith("softprops/action-gh-release@"))
    expect(String(release.if)).toContain("needs.resolve-meta.outputs.publish_docker != 'true'")
    expect(load("publish-npm-on-tag.yml").jobs["resolve-meta"].outputs.publish_docker).toBe("${{ steps.meta.outputs.publish_docker }}")
  })

  test("the install reads private packages with the job's token, not the publish secret", () => {
    expect(npmStep("Install dependencies").env).toEqual({ NPM_TOKEN: "${{ github.token }}" })
  })

  test(".github/workflows keeps the same publish-npm-on-tag.yml", () => {
    const copy = readFileSync(join(WORKFLOWS, "../.github/workflows/publish-npm-on-tag.yml"), "utf-8")
    expect(copy).toBe(readFileSync(join(WORKFLOWS, "publish-npm-on-tag.yml"), "utf-8"))
  })

  test("the swift mirror push doesn't send the checkout's GITHUB_TOKEN to the mirror", () => {
    const run: string = load("publish-swift-mirror-on-tag.yml").jobs["publish-swift-mirror"].steps
      .find((s: any) => s.name?.startsWith("Publish to the mirror")).run
    const scoped = run.indexOf('http.https://github.com/$GITHUB_REPOSITORY/.extraheader')
    expect(scoped).toBeGreaterThan(0)
    expect(scoped).toBeLessThan(run.indexOf("git ls-remote"))
    expect(scoped).toBeLessThan(run.indexOf("git push"))
  })
})

// the two action scripts against a real repo: a clone without the tag gets its
// annotation; a tag of a package that isn't here is skipped
describe("resolve-tag-meta and resolve-package-dir on a checkout", () => {
  let repo: Awaited<ReturnType<typeof makeRepo>>
  let clone: string
  const ENV = { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" }

  beforeAll(async () => {
    repo = await makeRepo()
    await repo.commit("chore: init", { "ts/pkg/package.json": JSON.stringify({ name: "@k/pkg", version: "1.0.0" }) })
    await repo.git("tag", "-a", "just-kit-swift@0.2.0", "-m", JSON.stringify({ deployTargets: ["swift-mirror"] }))
    await repo.git("push", "-q", "origin", "main", "just-kit-swift@0.2.0")
    clone = join(repo.dir, "..", "clone")
    // like actions/checkout with fetch-depth 1: no tags
    await exec(["git", "clone", "-q", "--depth=1", "--no-tags", `file://${repo.remote}`, clone], { env: ENV })
  })
  afterAll(async () => { await repo?.cleanup() })

  const run = async (action: string, env: Record<string, string>) => {
    const out = join(clone, "..", `out-${action}`)
    await writeFile(out, "")
    let log = ""
    let ok = true
    try {
      log = await exec(["bun", "run", join(ACTIONS, action, "src/index.ts")], { cwd: clone, env: { ...ENV, GITHUB_OUTPUT: out, ...env } })
    } catch (err) {
      ok = false
      log = String(err)
    }
    const outputs = Object.fromEntries((await readFile(out, "utf-8")).split("\n").filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]))
    return { ok, log, outputs }
  }

  test("resolve-tag-meta fetches the annotated tag the checkout lacks", async () => {
    const { ok, outputs } = await run("resolve-tag-meta", { TAG: "just-kit-swift@0.2.0" })
    expect(ok).toBe(true)
    expect(outputs.has_annotation).toBe("true")
    expect(outputs.publish_swift_mirror).toBe("true")
    expect(outputs.publish_npm).toBe("false")
    expect(outputs.publish_crates).toBe("false")
  })

  test("resolve-package-dir skips a tag of a package that isn't here, or fails when asked to", async () => {
    const skipped = await run("resolve-package-dir", { TAG_NAME: "just-kit-swift@0.2.0", IF_MISSING: "skip" })
    expect(skipped.ok).toBe(true)
    expect(skipped.outputs.found).toBe("false")
    expect(skipped.log).toContain('no module here matches "just-kit-swift"')

    const failed = await run("resolve-package-dir", { TAG_NAME: "just-kit-swift@0.2.0" })
    expect(failed.ok).toBe(false)

    const found = await run("resolve-package-dir", { TAG_NAME: "@k/pkg@1.0.0", IF_MISSING: "skip" })
    expect(found.outputs).toMatchObject({ found: "true", dir: "ts/pkg" })
  })
})
