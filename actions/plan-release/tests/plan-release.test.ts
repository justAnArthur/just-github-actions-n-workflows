import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { exec } from "@justanarthur/just-github-actions-n-workflows-lib/exec"
import { makeRepo } from "../../../lib/tests/support/git-repo"

const SCRIPT = join(import.meta.dir, "../src/index.ts")
const json = (v: unknown) => JSON.stringify(v, null, 2) + "\n"

// seo is in a release group of its own folder; blog is a plain package. path detection
// (groups) reads seo's files, a scope reads either one with no file at all
const FILES: Record<string, string> = {
  ".justactions.yml": "release:\n  groups:\n    seo-site: [packages/seo, packages/seo-extras]\n",
  "package.json": json({ name: "root", private: true, workspaces: ["packages/*"] }),
  "packages/seo/package.json": json({ name: "@org/seo", version: "1.0.0" }),
  "packages/seo/src/index.ts": "export {}\n",
  "packages/seo-extras/package.json": json({ name: "@org/seo-extras", version: "1.0.0" }),
  "packages/blog/package.json": json({ name: "@org/blog", version: "1.0.0" }),
  "packages/blog/src/index.ts": "export {}\n"
}

describe("plan-release", () => {
  let repo: Awaited<ReturnType<typeof makeRepo>>
  let n = 0

  beforeAll(async () => {
    repo = await makeRepo()
    await repo.commit("chore: scaffold", FILES)
  })

  afterAll(async () => {
    await repo?.cleanup()
  })

  // commits one change on top of the last one and plans exactly that range
  async function plan(message: string, files: Record<string, string> = {}, event?: unknown) {
    const base = (await repo.git("rev-parse", "HEAD")).trim()
    await repo.commit(message, files)
    const outFile = join(repo.dir, "..", `github-output-${n++}`)
    const eventFile = join(repo.dir, "..", `event-${n}.json`)
    if (event) await writeFile(eventFile, JSON.stringify(event))
    const stdout = await exec(["bun", "run", SCRIPT], {
      cwd: repo.dir,
      env: { PLAN_BASE: base, PLAN_HEAD: "HEAD", GITHUB_OUTPUT: outFile, ...(event ? { GITHUB_EVENT_PATH: eventFile } : {}), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
      timeoutMs: 60_000
    })
    const printed = JSON.parse(stdout.trim().split("\n").pop()!)
    const output = (await readFile(outFile, "utf-8")).trim()
    expect(output).toBe(`plan=${JSON.stringify(printed)}`)
    return printed
  }

  const seo = (level: string) => [{ unit: "seo-site", members: ["@org/seo", "@org/seo-extras"], level }]
  const touchSeo = () => ({ "packages/seo/src/index.ts": `export const n = ${n}\n` })

  test("fix(seo)!: is major for the seo group", async () => {
    expect(await plan("fix(seo)!: drop the old sitemap", touchSeo())).toEqual(seo("major"))
  })

  test("feat!(seo): is major for the seo group", async () => {
    expect(await plan("feat!(seo): new sitemap format", touchSeo())).toEqual(seo("major"))
  })

  test("a scoped commit that touches no files still plans its package", async () => {
    expect(await plan("feat(blog): announce the blog")).toEqual([{ unit: "@org/blog", members: ["@org/blog"], level: "minor" }])
  })

  test("a BREAKING CHANGE footer is major, found by path under a non-scoped title", async () => {
    expect(await plan("chore: tidy\n\nBREAKING CHANGE: the sitemap moved", touchSeo())).toEqual(seo("major"))
  })

  test("[skip bump] plans nothing", async () => {
    expect(await plan("fix(seo)!: bump the version [skip bump]", touchSeo())).toEqual([])
  })

  test("a path change with a type of its own gives that level; the highest of a range wins", async () => {
    const base = (await repo.git("rev-parse", "HEAD")).trim()
    await repo.commit("feat: more sitemap", touchSeo())
    await repo.commit("fix(blog): typo", { "packages/blog/src/index.ts": "export const typo = 1\n" })
    const stdout = await exec(["bun", "run", SCRIPT], {
      cwd: repo.dir,
      env: { PLAN_BASE: base, GITHUB_OUTPUT: join(repo.dir, "..", "github-output-range"), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
      timeoutMs: 60_000
    })
    expect(JSON.parse(stdout.trim().split("\n").pop()!)).toEqual([
      { unit: "@org/blog", members: ["@org/blog"], level: "patch" },
      ...seo("minor")
    ])
  })

  describe("on a pull_request event", () => {
    const pr = (title: string) => ({ pull_request: { number: 7, head: { label: "org:feat/x" }, title } })

    test("the merge commit's PR title counts, as the push will carry it", async () => {
      expect(await plan("chore: tidy", touchSeo(), pr("feat(seo)!: new sitemap"))).toEqual(seo("major"))
    })

    test("a [skip bump] in the PR title releases nothing, as the workflow skips the push", async () => {
      expect(await plan("feat(seo)!: sitemap", touchSeo(), pr("feat(seo)!: sitemap [skip bump]"))).toEqual([])
    })

    test("without a marker in the title the commits decide as before", async () => {
      expect(await plan("fix(seo): typo", touchSeo(), pr("a plain title"))).toEqual(seo("patch"))
    })
  })
})
