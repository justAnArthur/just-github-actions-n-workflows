import { afterEach, beforeEach, expect, test } from "bun:test"
import { join } from "node:path"
import { makeRepo } from "../../../lib/tests/support/git-repo"

const entry = join(import.meta.dir, "..", "src", "index.ts")
const TEMPLATES = join(import.meta.dir, "..", "..", "..", "workflows")

let repo: Awaited<ReturnType<typeof makeRepo>>
beforeEach(async () => { repo = await makeRepo() })
afterEach(() => repo.cleanup())

async function run(tags: string[]) {
  const proc = Bun.spawn(["bun", "run", entry], {
    cwd: repo.dir,
    env: {
      ...process.env, TAGS: JSON.stringify(tags), DISPATCH_TOKEN: "t", GITHUB_REPOSITORY: "o/r",
      GITHUB_API_URL: "http://127.0.0.1:1", WORKFLOWS_DIR: TEMPLATES
    },
    stdout: "pipe", stderr: "pipe"
  })
  const [out, code] = [await new Response(proc.stdout).text(), await proc.exited]
  return { out, code }
}

test("fails, naming the tag, for a tag without a deploy-target annotation", async () => {
  await repo.commit("feat: one")
  await repo.git("tag", "a@1.0.0")
  const { out, code } = await run(["a@1.0.0"])
  expect(code).toBe(1)
  expect(out).toContain("a@1.0.0: no deploy-target annotation found")
})

test("fails for a tag that does not exist", async () => {
  await repo.commit("feat: one")
  const { out, code } = await run(["ghost@1.0.0"])
  expect(code).toBe(1)
  expect(out).toContain("ghost@1.0.0: no deploy-target annotation found")
})
