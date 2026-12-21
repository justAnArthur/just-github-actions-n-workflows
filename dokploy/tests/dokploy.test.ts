import { describe, expect, test } from "bun:test"
import { createDokployClient, type DokployDeployment, latestDeployment, waitForDeployment } from "../src/client"
import { dropEnvKeys, mergeEnv, parseEnvLines } from "../src/env"

describe("mergeEnv", () => {
  test("replaces existing keys in place", () => {
    expect(mergeEnv("A=1\nTAG=old\nB=2", "TAG=new")).toBe("A=1\nTAG=new\nB=2")
  })

  test("appends new keys in update order", () => {
    expect(mergeEnv("A=1", "C=3\nB=2")).toBe("A=1\nC=3\nB=2")
  })

  test("keeps comments, blank lines and untouched secrets", () => {
    const existing = "# app\nSECRET=s3cr3t=with=equals\n\nTAG=1.0.0\n"
    expect(mergeEnv(existing, "TAG=1.1.0")).toBe("# app\nSECRET=s3cr3t=with=equals\n\nTAG=1.1.0\n")
  })

  test("ignores blank and comment lines in updates", () => {
    expect(mergeEnv("A=1", "\n# note\nB=2\n")).toBe("A=1\nB=2")
  })

  test("handles CRLF in both inputs", () => {
    expect(mergeEnv("A=1\r\nTAG=old\r\n", "TAG=new\r\nB=2\r\n")).toBe("A=1\nTAG=new\nB=2\n")
  })

  test("builds from an empty env", () => {
    expect(mergeEnv("", "A=1\nB=2")).toBe("A=1\nB=2")
  })

  test("returns the input unchanged when nothing changes", () => {
    expect(mergeEnv("A=1\nB=2\n", "B=2")).toBe("A=1\nB=2\n")
  })
})

describe("quoted multi-line values", () => {
  const key = 'KEY="-----BEGIN-----\nTAG=inside\n# not a comment\n-----END-----"'

  test("parses one entry per value, whatever its lines look like", () => {
    expect([...parseEnvLines(`${key}\nB='x\ny' # note\nC=\`p\nq\`\n`)]).toEqual([
      ["KEY", key],
      ["B", "B='x\ny' # note"],
      ["C", "C=`p\nq`"]
    ])
  })

  test("keeps an escaped quote inside the value", () => {
    expect([...parseEnvLines('A="say \\"hi\nB=2"\nD=3').keys()]).toEqual(["A", "D"])
  })

  test("reads an unclosed quote as a one-line value, as Dokploy does", () => {
    expect([...parseEnvLines("A='it\nB=2").keys()]).toEqual(["A", "B"])
  })

  test("mergeEnv replaces the whole value and ignores keys inside another one", () => {
    expect(mergeEnv(`${key}\nTAG=old\n`, "TAG=new")).toBe(`${key}\nTAG=new\n`)
    expect(mergeEnv(`${key}\nTAG=old`, "KEY=flat")).toBe("KEY=flat\nTAG=old")
    expect(mergeEnv("A=1", key)).toBe(`A=1\n${key}`)
  })

  test("dropEnvKeys removes the whole value and ignores keys inside another one", () => {
    const existing = `A=1\r\n${key}\r\nTAG=old\r\n`
    expect(dropEnvKeys(existing, ["KEY"])).toBe("A=1\r\nTAG=old\r\n")
    expect(dropEnvKeys(existing, ["TAG"])).toBe(`A=1\r\n${key}\r\n`)
  })

  test("reads the export and colon forms Dokploy reads", () => {
    expect(dropEnvKeys("export A=1\nB: 2\nC=3", ["A", "B"])).toBe("C=3")
  })
})

describe("updates dotenv would not read as written", () => {
  const messageOf = (run: () => unknown) => {
    try {
      run()
    } catch (error) {
      return (error as Error).message
    }
    throw new Error("did not throw")
  }

  test.each([
    ["no assignment", "A=1\n\n# note\ns3cr3t", 4],
    ["a key dotenv can't read", "my key=s3cr3t", 1],
    ["no key", "A=1\r\n=s3cr3t", 2],
    ["the tail of a multi-line value", "A=1\ns3cr3t==\"\n-----END-----", 3]
  ])("mergeEnv throws on %s, naming the line and no value", (_, updates, line) => {
    expect(messageOf(() => mergeEnv("A=0", updates))).toBe(`env update line ${line}: not a KEY=VALUE assignment that dotenv reads`)
  })

  test.each([
    ["cut at a #", "A=\"s3cr3t#tail"],
    ["cut at its first line", "A='s3cr3t\nB=2"],
    ["closed with text after it", "A=\"s3cr3t\nmore\" tail"]
  ])("mergeEnv throws on an unclosed quote %s", (_, updates) => {
    expect(messageOf(() => mergeEnv("", updates))).toBe(
      "env update line 1: a quote is not closed, so dotenv would read a truncated value"
    )
  })

  test("accepts an unclosed quote dotenv reads whole, and text after a closed one", () => {
    expect(mergeEnv("", "B=2\nA='it\n")).toBe("B=2\nA='it")
    expect(mergeEnv("", "A=\"x\" y\nB=2")).toBe("A=\"x\" y\nB=2")
    expect(mergeEnv("", "A=a#note\n  # comment\n\n")).toBe("A=a#note")
  })

  test("keeps an empty colon value readable", () => {
    expect([...parseEnvLines(mergeEnv("", "A: \nB=2")).keys()]).toEqual(["A", "B"])
  })

  const unreadable = "the env would not read back as intended, most likely because of an unclosed quote"

  test("mergeEnv throws when a quote in the current env swallows an update", () => {
    expect(messageOf(() => mergeEnv('X="s3cr3t', 'B=y"'))).toBe(`current env line 1: ${unreadable}`)
    expect(messageOf(() => mergeEnv('# c\nX="s3cr3t\nA=1', 'C=say "hi"\nA=x"'))).toMatch(/^(env update|current env) line \d+: /)
  })

  test("dropEnvKeys throws when removing a line would let a quote swallow others", () => {
    expect(messageOf(() => dropEnvKeys('X="a\nA=s3cr3t"y\nB="', ["A"]))).toBe(`current env line 1: ${unreadable}`)
  })

  test("keeps unreadable lines that are already in the env", () => {
    const existing = "my key=1\nplain\nQ=\"cut#here\nA=0"
    expect(mergeEnv(existing, "A=1")).toBe("my key=1\nplain\nQ=\"cut#here\nA=1")
    expect(dropEnvKeys(existing, ["A"])).toBe("my key=1\nplain\nQ=\"cut#here\n")
  })

  test("dropEnvKeys throws on a key name dotenv can't read, without any value", () => {
    expect(messageOf(() => dropEnvKeys("A=1", ["A", "my key"]))).toBe("env key #2 to drop is not a name dotenv reads")
    expect(messageOf(() => dropEnvKeys("A=1", ["TOKEN=s3cr3t"]))).toBe("env key #1 to drop is not a name dotenv reads")
    expect(() => dropEnvKeys("A=1", [""])).toThrow(/not a name/)
  })
})

describe("dropEnvKeys", () => {
  test("removes only the lines of the given keys", () => {
    expect(dropEnvKeys("A=1\nTAG=old\nB=2\n", ["TAG"])).toBe("A=1\nB=2\n")
  })

  test("removes every line of a repeated or padded key", () => {
    expect(dropEnvKeys("TAG=1\n  TAG = 2\nTAG_X=3", ["TAG"])).toBe("TAG_X=3")
  })

  test("keeps comments, blank lines and line endings byte for byte", () => {
    const existing = "# TAG=commented\r\n\r\nTAG=1\r\n  S=a=b  \r\nplain\nEMPTY=\n\nLAST=1"
    expect(dropEnvKeys(existing, ["TAG"])).toBe("# TAG=commented\r\n\r\n  S=a=b  \r\nplain\nEMPTY=\n\nLAST=1")
  })

  test("returns the input unchanged when no key matches", () => {
    expect(dropEnvKeys("A=1\r\nB=2", ["C"])).toBe("A=1\r\nB=2")
    expect(dropEnvKeys("", ["A"])).toBe("")
  })
})

function deployment(id: string, status: string, minute: number): DokployDeployment {
  return { deploymentId: id, status, createdAt: new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString() }
}

function stubClient(...polls: DokployDeployment[][]) {
  let call = 0
  return {
    calls: () => call,
    listDeployments: async () => polls[Math.min(call++, polls.length - 1)]
  }
}

const fast = { timeoutMs: 200, intervalMs: 5 }

describe("waitForDeployment", () => {
  test("returns the new deployment once it is done", async () => {
    const old = deployment("old", "done", 0)
    const client = stubClient(
      [old],
      [old, deployment("new", "running", 1)],
      [deployment("new", "done", 1), old]
    )
    const result = await waitForDeployment(client, "c1", "old", fast)
    expect(result.deploymentId).toBe("new")
    expect(client.calls()).toBe(3)
  })

  test("ignores the previous deployment even when it is done", async () => {
    const client = stubClient([deployment("old", "done", 0)])
    await expect(waitForDeployment(client, "c1", "old", { timeoutMs: 30, intervalMs: 5 })).rejects.toThrow(/no new deployment started/)
  })

  test("throws with the failed deployment as cause", async () => {
    const failed = deployment("new", "error", 1)
    const client = stubClient([deployment("old", "done", 0), failed])
    const error = await waitForDeployment(client, "c1", "old", fast).catch((e) => e)
    expect(error.message).toMatch(/new.*"error"/)
    expect(error.cause).toEqual(failed)
  })

  test("times out while the new deployment keeps running", async () => {
    const client = stubClient([deployment("old", "done", 0), deployment("new", "running", 1)])
    await expect(waitForDeployment(client, "c1", "old", { timeoutMs: 30, intervalMs: 5 })).rejects.toThrow(/timed out.*still "running"/)
  })

  test("accepts any deployment when there was none before", async () => {
    const client = stubClient([], [deployment("first", "done", 0)])
    expect((await waitForDeployment(client, "c1", "", fast)).deploymentId).toBe("first")
  })
})

describe("latestDeployment", () => {
  test("picks the newest by createdAt regardless of order", () => {
    expect(latestDeployment([deployment("a", "done", 1), deployment("b", "done", 3), deployment("c", "done", 2)])?.deploymentId).toBe("b")
    expect(latestDeployment([])).toBeUndefined()
  })
})

describe("createDokployClient", () => {
  test("sends queries as GET params and mutations as JSON bodies", async () => {
    const requests: { url: string; init: RequestInit }[] = []
    const fakeFetch = (async (url: string, init: RequestInit) => {
      requests.push({ url, init })
      return new Response(JSON.stringify({ composeId: "c1" }))
    }) as unknown as typeof fetch
    const client = createDokployClient("https://dokploy.test/", "key", fakeFetch)

    await client.getCompose("c1")
    await client.updateCompose({ composeId: "c1", env: "A=1" })

    expect(requests[0].url).toBe("https://dokploy.test/api/compose.one?composeId=c1")
    expect(requests[0].init.method).toBe("GET")
    expect(requests[1].url).toBe("https://dokploy.test/api/compose.update")
    expect(JSON.parse(requests[1].init.body as string)).toEqual({ composeId: "c1", env: "A=1" })
    expect((requests[1].init.headers as Record<string, string>)["x-api-key"]).toBe("key")
  })

  test("errors carry method, path, status and a truncated body but not the key", async () => {
    const fakeFetch = (async () => new Response("x".repeat(2000), { status: 401 })) as unknown as typeof fetch
    const client = createDokployClient("https://dokploy.test", "super-secret", fakeFetch)
    const error = await client.listDeployments("c1").catch((e) => e)
    expect(error.message).toStartWith("dokploy GET /api/deployment.allByCompose failed with HTTP 401: xxx")
    expect(error.message.length).toBeLessThan(700)
    expect(error.message).not.toContain("super-secret")
  })
})
