import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { checkInstall } from "../src/checkInstall.js"
import Status from "../src/commands/status.js"
import { resolveRefSha } from "../src/github.js"
import { injectRefComment, type Lockfile } from "../src/lockfile.js"

const TMP = join(process.cwd(), ".tmp-status-check-test")
const WORKFLOWS = join(TMP, ".github", "workflows")
const SHA = "a".repeat(40)
const REF = "v1.0.0"
const UPSTREAM = "name: x\non: push\njobs:\n  a:\n    uses: justAnArthur/just-github-actions-n-workflows/actions/bump@main\n"

const lock: Lockfile = {
  ref: REF,
  installedAt: "2026-01-01T00:00:00.000Z",
  workflows: { "x.yml": { name: "x", file: "x.yml", ref: REF, installedAt: "2026-01-01T00:00:00.000Z" } },
}

const realFetch = globalThis.fetch

function stubFetch(status = 200, branches: string[] = []) {
  globalThis.fetch = (async (url: string) => {
    if (status !== 200) return new Response("nope", { status })
    const branch = url.match(/\/git\/ref\/heads\/(.+)$/)
    if (branch) return branches.includes(decodeURIComponent(branch[1])) ? Response.json({}) : new Response("", { status: 404 })
    if (url.includes("/git/ref/tags/")) return Response.json({ object: { type: "commit", sha: SHA } })
    return new Response(UPSTREAM)
  }) as any
}

beforeEach(() => {
  rmSync(TMP, { recursive: true, force: true })
  mkdirSync(WORKFLOWS, { recursive: true })
  writeFileSync(join(WORKFLOWS, "x.yml"), injectRefComment(UPSTREAM, REF, SHA))
  stubFetch()
})

afterEach(() => {
  globalThis.fetch = realFetch
  rmSync(TMP, { recursive: true, force: true })
})

describe("checkInstall", () => {
  test("a clean install has no problems", async () => {
    expect(await checkInstall(TMP, lock)).toEqual([])
  })

  test("an edited installed file is reported", async () => {
    writeFileSync(join(WORKFLOWS, "x.yml"), injectRefComment(UPSTREAM, REF, SHA) + "# local\n")
    expect(await checkInstall(TMP, lock)).toEqual([".github/workflows/x.yml: differs from v1.0.0"])
  })

  test("a missing installed file is reported", async () => {
    rmSync(join(WORKFLOWS, "x.yml"))
    expect(await checkInstall(TMP, lock)).toEqual([".github/workflows/x.yml: missing"])
  })

  test("a hand-written workflow pinning another ref is reported with its line", async () => {
    writeFileSync(
      join(WORKFLOWS, "mine.yaml"),
      "jobs:\n  a:\n    uses: justAnArthur/just-github-actions-n-workflows/.github/workflows/y.yml@v0.9.0\n"
    )
    expect(await checkInstall(TMP, lock)).toEqual([
      `.github/workflows/mine.yaml:3: pinned to v0.9.0, expected ${SHA}`,
    ])
  })
})

describe("checkInstall: refs", () => {
  test("an entry installed at another ref than the lock is reported without a content compare", async () => {
    const mixed = { ...lock, workflows: { "x.yml": { ...lock.workflows["x.yml"], ref: "v0.9.0" } } }
    expect(await checkInstall(TMP, mixed)).toEqual([
      ".github/workflows/x.yml: installed at v0.9.0, the lock is at v1.0.0: run update",
    ])
  })

  test("a lock at a branch is reported", async () => {
    stubFetch(200, ["main"])
    expect(await checkInstall(TMP, { ...lock, ref: "main" })).toEqual(["main is a branch; pin with update --ref <tag|sha>"])
  })

  test("a pin to another sha in an installed file is reported", async () => {
    writeFileSync(join(WORKFLOWS, "x.yml"), injectRefComment(UPSTREAM, REF, SHA).replace(SHA, "b".repeat(40)))
    const problems = await checkInstall(TMP, lock)
    expect(problems).toContain(`.github/workflows/x.yml:6: pinned to ${"b".repeat(40)}, expected ${SHA}`)
  })

  test("injectRefComment keeps the quotes of a quoted pin", () => {
    const out = injectRefComment(`    uses: "justAnArthur/just-github-actions-n-workflows/actions/bump@main"\n`, REF, SHA)
    expect(out).toContain(`uses: "justAnArthur/just-github-actions-n-workflows/actions/bump@${SHA}"`)
  })

  test("a quoted hand-written pin to another ref is reported", async () => {
    writeFileSync(join(WORKFLOWS, "q.yml"), `jobs:\n  a:\n    uses: 'justanarthur/just-github-actions-n-workflows/actions/bump@v0.1.0'\n`)
    expect(await checkInstall(TMP, lock)).toEqual([`.github/workflows/q.yml:3: pinned to v0.1.0, expected ${SHA}`])
  })
})

describe("status --check", () => {
  // oclif's Command.catch sets it, which would fail the whole run. only here: it keeps an
  // already set code, so a reset before this test would hide the one it is meant to set
  afterEach(() => {
    process.exitCode = 0
  })

  test("a missing lock fails", async () => {
    await expect(Status.run(["--check", "--cwd", TMP], join(import.meta.dir, ".."))).rejects.toThrow(/no workflows installed/)
    expect(process.exitCode).toBe(1)
  })
})

describe("resolveRefSha", () => {
  test("falls back to the commit lookup when the tag is not found", async () => {
    globalThis.fetch = (async (url: string) =>
      url.includes("/git/ref/tags/") ? new Response("", { status: 404 }) : Response.json({ sha: SHA })) as any
    expect(await resolveRefSha("feature")).toBe(SHA)
  })

  test("throws with the status and a token hint when the API refuses", async () => {
    stubFetch(403)
    await expect(resolveRefSha("v1.0.0")).rejects.toThrow(/403.*GITHUB_TOKEN/)
  })
})
