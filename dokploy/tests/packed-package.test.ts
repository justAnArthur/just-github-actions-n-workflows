import { afterAll, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const source = join(import.meta.dir, "..")
const name = "@justanarthur/just-github-actions-n-workflows-dokploy"
const tmp = mkdtempSync(join(tmpdir(), "dokploy-pack-"))

afterAll(() => rmSync(tmp, { recursive: true, force: true }))

const run = (cwd: string, command: string, ...args: string[]) => execFileSync(command, args, { cwd, encoding: "utf-8" })

const script = `
import { createDokployClient, dropEnvKeys, mergeEnv, waitForDeployment } from "${name}"

let polls = 0
const client = createDokployClient("https://dokploy.test", "key", async (url) =>
  new Response(url.includes("deployment.all")
    ? JSON.stringify(polls++ < 1 ? [] : [{ deploymentId: "d1", status: "done", description: "r1", createdAt: "2026-01-01T00:00:00Z" }])
    : ""))
await client.deployCompose("c1", "title", "r1")
const { deploymentId } = await waitForDeployment(client, "c1", { description: "r1", idsBefore: [] }, { timeoutMs: 1000, intervalMs: 1 })
console.log(JSON.stringify({ deploymentId, env: dropEnvKeys(mergeEnv("A=1", "B=2"), ["A"]) }))
`

const typed = `
import { createDokployClient, dropEnvKeys, type DokployClient } from "${name}"

export const client: DokployClient = createDokployClient("url", "key")
export const env: string = dropEnvKeys("A=1", ["A"])
`

test("the packed package runs under node and bun, and type-checks", () => {
  // packed from a copy, so prepack builds there and the repo gets no dist
  const copy = join(tmp, "repo", "dokploy")
  cpSync(source, copy, { recursive: true, filter: (path) => !/[\\/](node_modules|dist)$/.test(path) })
  cpSync(join(source, "..", "tsconfig.base.json"), join(tmp, "repo", "tsconfig.base.json"))
  symlinkSync(join(source, "node_modules"), join(copy, "node_modules"))
  const tarball = run(copy, "bun", "pm", "pack", "--quiet", "--destination", tmp).trim().split("\n").at(-1)!

  const consumer = join(tmp, "consumer")
  const installed = join(consumer, "node_modules", name)
  mkdirSync(installed, { recursive: true })
  run(consumer, "tar", "-xzf", tarball, "-C", installed, "--strip-components=1")
  writeFileSync(join(consumer, "package.json"), `{ "type": "module" }`)
  writeFileSync(join(consumer, "main.mjs"), script)
  writeFileSync(join(consumer, "typed.ts"), typed)

  // bun takes the "bun" export condition, the shipped src; node takes dist
  for (const runtime of ["node", "bun"]) {
    expect(JSON.parse(run(consumer, runtime, "main.mjs"))).toEqual({ deploymentId: "d1", env: "B=2" })
  }
  const tsc = join(source, "node_modules", ".bin", "tsc")
  const types = join(source, "node_modules", "@types")
  run(consumer, tsc, "--noEmit", "--strict", "--module", "nodenext", "--types", "node", "--typeRoots", types, "typed.ts")
}, 60_000)
