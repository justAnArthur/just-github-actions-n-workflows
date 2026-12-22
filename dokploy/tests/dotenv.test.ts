import { describe, expect, test } from "bun:test"
import { parse } from "dotenv"

import { dropEnvKeys, mergeEnv, readEnvValues } from "../src/env"

// dotenv is what dokploy reads an env with, so it decides whether an edit is right
const table = [
  "",
  "\n",
  "A=1",
  "A=1\nB=2\n",
  "# A=0\n\nB=x # note\r\nC=a#b\r\n",
  "export A=1\nB: 2\nC:\nnext\nD: \nE=",
  "A=\"multi\nB=inside\n# inside\"\nB=2",
  "A='x\\'y'\nB=`p\nq`\nC=\"a\\nb\"",
  "A=1\nA=2\n  A = 3",
  "A=\"unclosed\nB=2",
  "A='it\nB=2\n",
  "A=\"x\" y\nB=\"z",
  "plain\nmy key=1\n=2\nA=1",
  "A\n=1\nB=\n\"2\""
]

const atoms = ["A", "B", "C", "=", "=", '"', "'", "`", "\\", "#", " ", "\n", "\n", "\r\n", "x", "n", ": ", ":", "export "]

let seed = 7
const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below
const env = () => Array.from({ length: random(16) }, () => atoms[random(atoms.length)]).join("")

const cases = [
  ...table.flatMap((existing) => table.map((updates): [string, string] => [existing, updates])),
  ...Array.from({ length: 20_000 }, (): [string, string] => [env(), env()])
]

// the only way to fail: an error naming a line, never a different env
function attempt(edit: () => string): string | undefined {
  try {
    return edit()
  } catch (error) {
    expect((error as Error).message).toMatch(/^(env update|current env|resulting env) line \d+: /)
    return undefined
  }
}

describe("against dotenv", () => {
  test("readEnvValues reads every value as dotenv does", () => {
    for (const env of cases.flat()) {
      expect({ env, read: Object.fromEntries(readEnvValues(env)) }).toEqual({ env, read: parse(env) })
    }
  })

  test("mergeEnv reads as the current env overridden by the updates", () => {
    let merged = 0
    for (const [existing, updates] of cases) {
      const result = attempt(() => mergeEnv(existing, updates))
      if (result === undefined) continue
      merged++
      expect({ existing, updates, read: parse(result) }).toEqual({ existing, updates, read: { ...parse(existing), ...parse(updates) } })
    }
    expect(merged).toBeGreaterThan(2_000)
  })

  test("dropEnvKeys removes exactly the named keys", () => {
    let dropped = 0
    for (const [existing] of cases) {
      const keys = ["A", "xB"].slice(0, 1 + random(2))
      const result = attempt(() => dropEnvKeys(existing, keys))
      if (result === undefined) continue
      dropped++
      const read = parse(existing)
      for (const key of keys) delete read[key]
      expect({ existing, keys, read: parse(result) }).toEqual({ existing, keys, read })
    }
    expect(dropped).toBeGreaterThan(10_000)
  })
})

describe("readEnvValues", () => {
  test("reads a key edited by hand without its comment and quotes", () => {
    expect([...readEnvValues("TOKEN=real # note\r\nexport B='x # y' # z\nC=\"a\\nb\"\nTOKEN_X=")]).toEqual([
      ["TOKEN", "real"],
      ["B", "x # y"],
      ["C", "a\nb"],
      ["TOKEN_X", ""]
    ])
  })
})
