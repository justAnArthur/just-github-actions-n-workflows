import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { checkInstall } from "../src/check.js"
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

function stubFetch(status = 200) {
  globalThis.fetch = (async (url: string) => {
    if (status !== 200) return new Response("nope", { status })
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

describe("resolveRefSha", () => {
  test("throws with the status and a token hint when the API refuses", async () => {
    stubFetch(403)
    await expect(resolveRefSha("v1.0.0")).rejects.toThrow(/403.*GITHUB_TOKEN/)
  })
})
