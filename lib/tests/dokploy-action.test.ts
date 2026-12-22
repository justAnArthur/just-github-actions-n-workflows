import { afterAll, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createDokployClient } from "@justanarthur/just-github-actions-n-workflows-dokploy"

import { deployAndReport } from "../src/dokploy/action"

const tmp = mkdtempSync(join(tmpdir(), "dokploy-action-"))
const previousOutput = process.env.GITHUB_OUTPUT
afterAll(() => {
  if (previousOutput === undefined) delete process.env.GITHUB_OUTPUT
  else process.env.GITHUB_OUTPUT = previousOutput
  rmSync(tmp, { recursive: true, force: true })
})

test("waits for the deployment it started, not for a newer one of somebody else", async () => {
  process.env.GITHUB_OUTPUT = join(tmp, "output")
  writeFileSync(process.env.GITHUB_OUTPUT, "")
  let description = ""
  const fakeFetch = (async (url: string, init: RequestInit) => {
    if (url.includes("compose.deploy")) {
      description = JSON.parse(init.body as string).description
      return new Response("{}")
    }
    return new Response(JSON.stringify([
      { deploymentId: "theirs", status: "error", description: "", createdAt: "2026-01-02T00:00:00Z" },
      { deploymentId: "ours", status: "done", description, createdAt: "2026-01-01T00:00:00Z" }
    ]))
  }) as unknown as typeof fetch

  await deployAndReport(createDokployClient("https://dokploy.test", "key", fakeFetch), "c1", { wait: true, timeoutMs: 1000 })

  expect(description).toMatch(/^[0-9a-f-]{36}$/)
  const output = readFileSync(process.env.GITHUB_OUTPUT, "utf-8")
  for (const value of [description, "ours", "done"]) expect(output).toContain(value)
})
