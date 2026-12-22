import { describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parse } from "dotenv"

import { mergeEnv, quoteEnvEntry } from "../src/env"

// what dokploy v0.30.8 and v0.31.13 write to a compose's .env: getCreateEnvFileCommand
// (packages/server/src/utils/builders/compose.ts) puts the env between lines of its own, and
// prepareEnvironmentVariablesForFile (utils/docker/utils.ts) reads it with dotenv and escapes it
function dokployEnvFile(env: string): string {
  return Object.entries(parse(`APP_NAME=app\nCOMPOSE_PROJECT_NAME=app\n${env}\nDOCKER_CONFIG=/root/.docker`))
    .map(([key, value]) => {
      const escaped = value
        .replace(/\\/g, "\\\\")
        .replace(/"/g, '\\"')
        .replace(/\$(?!\{[A-Za-z_][A-Za-z0-9_]*(?::?[-+?][^{}]*)?\})/g, "\\$")
      return `${key}="${escaped}"`
    })
    .join("\n")
}

const awkward = [
  "", "plain", " padded ", "\ttab\t", "a=b", "# not a comment", "a #b", "é ☃ 𝄞",
  "$", "$$", "$HOME", "cost: 5$", "a${", "${1}", "${ A }", "${A", "$${", "{{x}}", "$(id)",
  "\\", "a\\", "a\\\\", "C:\\dir\\file", "\\$", "\\${", "a\\nb", "a\\rb", "\\t", '\\"', "\\'",
  '"', "'", "`", '"quoted"', "'quoted'", "`quoted`", "a'b", "a\"b'c", "a`b\"c", "a'b`c",
  "a\nb", "\nleading and trailing\n", "a\n\nB=2\n# c", 'line\n"quoted line"\nline', "-----BEGIN KEY-----\nab+/=\n-----END KEY-----\n",
  '{"json":"va\\"lue","n":"a\\nb"}', "enc:v1:first line", "a\nb enc:v1:"
]

const atoms = ["a", "n", " ", '"', "'", "`", "\\", "$", "{", "}", "#", "=", ":", "-", "\n", "\t", "é", "${", "\\n", "A"]
let seed = 7
const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below
const fuzzed = Array.from({ length: 3_000 }, () => Array.from({ length: random(12) }, () => atoms[random(atoms.length)]).join(""))

function tryQuote(value: string): string | undefined {
  try {
    return quoteEnvEntry("K", value)
  } catch {
    return undefined
  }
}

// every value the helper accepts, all in one env so that one entry could swallow another
const accepted = [...awkward, ...fuzzed].filter((value) => tryQuote(value) !== undefined)
const entries = accepted.map((value, i) => quoteEnvEntry(`K${i}`, value))
const env = mergeEnv("", entries.join("\n"))
const expected = Object.fromEntries(accepted.map((value, i) => [`K${i}`, value]))

const hasCompose = spawnSync("docker", ["compose", "version"]).status === 0

describe("quoteEnvEntry", () => {
  test("carries every awkward value", () => {
    expect(awkward.filter((value) => tryQuote(value) === undefined)).toEqual([])
    expect(accepted.length).toBeGreaterThan(1_500)
  })

  test("is read back byte for byte by dokploy's dotenv", () => {
    expect(parse(env)).toEqual(expected)
    // each entry alone too, so none depends on its neighbours
    for (const [i, entry] of entries.entries()) expect(parse(entry)).toEqual({ [`K${i}`]: accepted[i] })
  })

  // no daemon needed: `config` only parses
  test.skipIf(!hasCompose)("reaches a container byte for byte through compose", () => {
    const dir = mkdtempSync(join(tmpdir(), "dokploy-env-"))
    try {
      writeFileSync(join(dir, ".env"), dokployEnvFile(env))
      const interpolated = accepted.map((_, i) => `      I${i}: \${K${i}}`).join("\n")
      writeFileSync(join(dir, "compose.yml"), `services:\n  s:\n    image: x\n    env_file: .env\n    environment:\n${interpolated}\n`)
      const { status, stdout, stderr } = spawnSync("docker", ["compose", "--env-file", ".env", "config", "--format", "json"], {
        cwd: dir,
        encoding: "utf-8",
        env: { PATH: process.env.PATH, HOME: process.env.HOME },
        maxBuffer: 1 << 26
      })
      expect({ status, stderr }).toEqual({ status: 0, stderr: "" })
      // config prints a literal "$" as "$$"
      const read: Record<string, string> = Object.fromEntries(
        Object.entries(JSON.parse(stdout).services.s.environment as Record<string, string>).map(([k, v]) => [k, v.replaceAll("$$", "$")])
      )
      accepted.forEach((value, i) => expect([read[`K${i}`], read[`I${i}`]]).toEqual([value, value]))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test.each([
    ["a ${NAME} reference", "s3cr3t${HOME}", "holds ${NAME}, which compose would expand"],
    ["a ${NAME:-default} reference", "s3cr3t${A:-b}", "holds ${NAME}, which compose would expand"],
    ["a reference behind a backslash", "s3cr3t\\${A}", "holds ${NAME}, which compose would expand"],
    ["a dokploy reference", "s3cr3t${{", "holds ${{, which dokploy would resolve"],
    ["a carriage return", "s3cr3t\r\n", "holds a carriage return or a NUL byte"],
    ["a NUL byte", "s3cr3t\0", "holds a carriage return or a NUL byte"],
    ["a line dokploy takes for an encrypted value", "s3cr3t\n  enc:v1:abc", "has a line starting with enc:v1:, which dokploy would take for an encrypted value"],
    ["all three quotes", "s3cr3t'\"`", "cannot be quoted so that dotenv reads it unchanged"],
    ["both other quotes beside a literal \\n", "s3cr3t'`\\n", "cannot be quoted so that dotenv reads it unchanged"],
    ["a trailing backslash and a #", "s3cr3t #\\", "cannot be quoted so that dotenv reads it unchanged"],
    ["a trailing backslash and a newline", "s3cr3t\nx\\", "cannot be quoted so that dotenv reads it unchanged"]
  ])("throws on %s, naming the key and no value", (_, value, reason) => {
    expect(() => quoteEnvEntry("TOKEN", value)).toThrow(new Error(`env value of TOKEN ${reason}`))
  })

  test("throws on a name dotenv can't read, printing neither", () => {
    expect(() => quoteEnvEntry("TOKEN=s3cr3t", "v")).toThrow(new Error("env key to quote is not a name dotenv reads"))
  })
})
