import { afterAll, expect, spyOn, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createDokployClient } from "@justanarthur/just-github-actions-n-workflows-dokploy"

import { deployAndReport, waitAndReport } from "../src/dokploy/action"

const tmp = mkdtempSync(join(tmpdir(), "dokploy-action-"))
const previousOutput = process.env.GITHUB_OUTPUT
afterAll(() => {
  if (previousOutput === undefined) delete process.env.GITHUB_OUTPUT
  else process.env.GITHUB_OUTPUT = previousOutput
  rmSync(tmp, { recursive: true, force: true })
})

function outputFile(): () => string {
  const file = join(tmp, crypto.randomUUID())
  writeFileSync(file, "")
  process.env.GITHUB_OUTPUT = file
  return () => readFileSync(file, "utf-8")
}

test("waits for the deployment it started, not for a newer one of somebody else", async () => {
  const output = outputFile()
  let description = ""
  const theirs = { deploymentId: "theirs", status: "error", description: "", createdAt: "2026-01-02T00:00:00Z" }
  const fakeFetch = (async (url: string, init: RequestInit) => {
    if (url.includes("compose.deploy")) {
      description = JSON.parse(init.body as string).description
      return new Response("{}")
    }
    const mine = { deploymentId: "ours", status: "done", description, createdAt: "2026-01-01T00:00:00Z" }
    return new Response(JSON.stringify(description ? [theirs, mine] : [theirs]))
  }) as unknown as typeof fetch

  await deployAndReport(createDokployClient("https://dokploy.test", "key", fakeFetch), "c1", { wait: true, timeoutMs: 1000 })

  expect(description).toMatch(/^[0-9a-f-]{36}$/)
  expect(output()).toContain(`deployment_description=${description}\ndeployment_ids_before=["theirs"]\n`)
  expect(output()).toContain("deployment_id=ours\nstatus=done\n")
})

test.each<[string, number, string]>([
  ["a failed poll", 502, "unknown"],
  ["no deployment within the time", 200, "timeout"]
])("reports %s (HTTP %d) with status %s", async (_, httpStatus, status) => {
  const output = outputFile()
  const client = createDokployClient("https://dokploy.test", "key", (async () => new Response("[]", { status: httpStatus })) as unknown as typeof fetch)
  const exit = spyOn(process, "exit").mockImplementation(() => undefined as never)
  try {
    await waitAndReport(client, "c1", { description: "ours", idsBefore: [] }, 10)
    expect(exit).toHaveBeenCalledWith(1)
  } finally {
    exit.mockRestore()
  }
  expect(output()).toContain(`status=${status}\n`)
})
