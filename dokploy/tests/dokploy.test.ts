import { describe, expect, test } from "bun:test"
import { createDokployClient, DeploymentTimeoutError, type DokployClient, type DokployDeployment, waitForDeployment } from "../src/client"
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

function deployment(id: string, status: string, description: string): DokployDeployment {
  return { deploymentId: id, status, description, createdAt: "2026-01-01T00:00:00Z" }
}

function stubClient(...polls: DokployDeployment[][]) {
  let call = 0
  return {
    calls: () => call,
    listDeployments: async () => polls[Math.min(call++, polls.length - 1)]
  }
}

const fast = { timeoutMs: 200, intervalMs: 5 }
const short = { timeoutMs: 30, intervalMs: 5 }
const ours = { description: "ours", idsBefore: ["old"] }
// what dokploy leaves of a git-sourced compose's deployment once it has finished
const rewritten = (id: string, status: string) => deployment(id, status, "Commit: abc123")

const failureOf = (client: ReturnType<typeof stubClient>, options = fast) =>
  waitForDeployment(client, "c1", ours, options).then(
    () => {
      throw new Error("did not fail")
    },
    (error: Error) => error
  )

describe("waitForDeployment", () => {
  const old = rewritten("old", "done")

  test("returns the deployment with its description once it is done, whatever else finishes", async () => {
    const theirs = deployment("theirs", "done", "theirs")
    const client = stubClient(
      [old, theirs],
      [old, theirs, deployment("mine", "running", "ours")],
      [deployment("later", "done", "theirs"), deployment("mine", "done", "ours"), theirs, old]
    )
    expect((await waitForDeployment(client, "c1", ours, fast)).deploymentId).toBe("mine")
    expect(client.calls()).toBe(3)
  })

  test("finds a deployment that finished before the wait began", async () => {
    const client = stubClient([old, deployment("mine", "done", "ours"), rewritten("theirs", "done")])
    expect((await waitForDeployment(client, "c1", ours, fast)).deploymentId).toBe("mine")
  })

  test("follows the deployment by id once it was seen", async () => {
    const client = stubClient([deployment("mine", "running", "ours")], [rewritten("mine", "done")])
    expect((await waitForDeployment(client, "c1", ours, fast)).deploymentId).toBe("mine")
  })

  test("looks for a deployment not yet listed at least once a second", async () => {
    const client = stubClient([], [deployment("mine", "done", "ours")])
    expect((await waitForDeployment(client, "c1", ours, { timeoutMs: 1500, intervalMs: 60_000 })).deploymentId).toBe("mine")
  })

  // a git-sourced deployment that fails at once is rewritten before it is ever seen
  test("stops early when two polls in a row list new rewritten deployments and not ours", async () => {
    const client = stubClient([old], [rewritten("n2", "error"), rewritten("n1", "done"), old])
    const error = await failureOf(client, { timeoutMs: 60_000, intervalMs: 5 })
    expect(error.message).toBe(
      'compose c1 lists no deployment described "ours", but new ones ended: n2 (error), n1 (done). ' +
      "dokploy replaces the description of git-sourced deployments, so ours can't be told from somebody else's"
    )
    expect(error).not.toBeInstanceOf(DeploymentTimeoutError)
    expect(error.cause).toBeUndefined()
    expect(client.calls()).toBe(3)
  })

  test("still finds ours when it is listed one poll after somebody else's ended", async () => {
    const client = stubClient(
      [rewritten("theirs", "done"), old],
      [deployment("mine", "running", "ours"), rewritten("theirs", "done"), old],
      [deployment("mine", "done", "ours"), rewritten("theirs", "done"), old]
    )
    expect((await waitForDeployment(client, "c1", ours, fast)).deploymentId).toBe("mine")
  })

  test("asks again while the ended deployments keep changing", async () => {
    const client = stubClient([rewritten("n1", "done"), old], [rewritten("n2", "done"), rewritten("n1", "done"), old])
    expect((await failureOf(client)).message).toContain("n2 (done), n1 (done)")
    expect(client.calls()).toBe(3)
  })

  // a connection that only ends when its request is aborted
  const hanging = (signal?: AbortSignal) =>
    new Promise<never>((_, reject) => signal?.addEventListener("abort", () => reject(signal.reason)))

  test.each<[string, DokployDeployment[][], string]>([
    ["before ours is seen", [], 'no deployment described "ours" started'],
    ["after ours is seen", [[deployment("mine", "running", "ours")]], 'deployment mine still "running"']
  ])("gives up on a request that hangs %s when the time is over", async (_, answers, state) => {
    let call = 0
    const client = {
      listDeployments: (_: string, signal?: AbortSignal) => call < answers.length ? Promise.resolve(answers[call++]) : hanging(signal)
    }
    const error = await waitForDeployment(client, "c1", ours, { timeoutMs: 50, intervalMs: 5 }).catch((e) => e)
    expect(error).toBeInstanceOf(DeploymentTimeoutError)
    expect(error.message).toBe(`timed out after 0s waiting for compose c1: ${state}`)
  })

  test.each<[string, DokployDeployment[]]>([
    ["nothing new is listed", [old]],
    ["the new one is somebody else's, still described", [deployment("theirs", "done", ""), old]],
    ["the new one is still running", [deployment("theirs", "running", "theirs"), old]]
  ])("times out saying ours never started when %s", async (_, rows) => {
    const error = await failureOf(stubClient(rows), short)
    expect(error).toBeInstanceOf(DeploymentTimeoutError)
    expect(error.message).toEndWith('no deployment described "ours" started')
  })

  test("names a deployment that is no longer listed", async () => {
    const error = await failureOf(stubClient([deployment("mine", "running", "ours")], [old]), short)
    expect(error).toBeInstanceOf(DeploymentTimeoutError)
    expect(error.message).toEndWith("deployment mine is no longer listed")
  })

  test.each(["error", "cancelled"])("throws with the deployment as cause when it ends %s", async (status) => {
    const failed = deployment("mine", status, "ours")
    const error = await failureOf(stubClient([old, failed]))
    expect(error.message).toContain(`deployment mine of compose c1 ended with status "${status}"`)
    expect(error.cause).toEqual(failed)
  })

  test("times out while the deployment keeps running", async () => {
    const error = await failureOf(stubClient([deployment("mine", "running", "ours")]), short)
    expect(error).toBeInstanceOf(DeploymentTimeoutError)
    expect(error.message).toMatch(/timed out.*still "running"/)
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

function recordingClient(answer: unknown = {}) {
  const requests: { method: string; path: string; body?: unknown }[] = []
  const fakeFetch = (async (url: string, init: RequestInit) => {
    const { pathname, search } = new URL(url)
    requests.push({ method: init.method!, path: pathname + search, body: init.body && JSON.parse(init.body as string) })
    return new Response(JSON.stringify(answer))
  }) as unknown as typeof fetch
  return { requests, client: createDokployClient("https://dokploy.test", "key", fakeFetch) }
}

describe("endpoints", () => {
  test("listDeployments hands the signal to fetch", async () => {
    let given: AbortSignal | null | undefined
    const client = createDokployClient("https://dokploy.test", "key", (async (_: string, init: RequestInit) => {
      given = init.signal
      return new Response("[]")
    }) as unknown as typeof fetch)
    const { signal } = new AbortController()
    await client.listDeployments("c1", signal)
    expect(given).toBe(signal)
  })

  test.each<[string, (client: DokployClient) => Promise<unknown>, string]>([
    ["readLogs", (c) => c.readLogs({ composeId: "c1", containerId: "ab12", tail: 50, since: "5m" }), "/api/compose.readLogs?composeId=c1&containerId=ab12&tail=50&since=5m"],
    ["readLogs without tail and since", (c) => c.readLogs({ composeId: "c1", containerId: "ab12" }), "/api/compose.readLogs?composeId=c1&containerId=ab12"],
    ["readDeploymentLogs", (c) => c.readDeploymentLogs("d1", 10000), "/api/deployment.readLogs?deploymentId=d1&tail=10000"],
    ["readDeploymentLogs without tail", (c) => c.readDeploymentLogs("d1"), "/api/deployment.readLogs?deploymentId=d1"],
    ["listContainers", (c) => c.listContainers("app-x1"), "/api/docker.getContainersByAppNameMatch?appName=app-x1&appType=docker-compose"],
    ["listContainers on a server", (c) => c.listContainers("app-x1", "s1"), "/api/docker.getContainersByAppNameMatch?appName=app-x1&appType=docker-compose&serverId=s1"],
    ["version", (c) => c.version(), "/api/settings.getDokployVersion"]
  ])("%s is a GET", async (_, run, path) => {
    const { client, requests } = recordingClient("answer")
    expect(await run(client)).toBe("answer" as never)
    expect(requests).toEqual([{ method: "GET", path, body: undefined }])
  })

  test.each<[string, (client: DokployClient) => Promise<unknown>, string, unknown]>([
    ["updateCompose with an env file", (c) => c.updateCompose({ composeId: "c1", env: "A=1", createEnvFile: true }), "/api/compose.update", { composeId: "c1", env: "A=1", createEnvFile: true }],
    ["removeDeployment", (c) => c.removeDeployment("d1"), "/api/deployment.removeDeployment", { deploymentId: "d1" }],
    ["updateCompose with a command", (c) => c.updateCompose({ composeId: "c1", command: "compose up -d" }), "/api/compose.update", { composeId: "c1", command: "compose up -d" }]
  ])("%s is a POST", async (_, run, path, body) => {
    const { client, requests } = recordingClient(true)
    await run(client)
    expect(requests).toEqual([{ method: "POST", path, body }])
  })

  const answering = (status: number, body: string) =>
    createDokployClient("https://dokploy.test", "key", (async () => new Response(body, { status })) as unknown as typeof fetch)

  test("an error of a request that carried the env holds no part of the answer", async () => {
    const client = answering(400, "echo A=s3cr3t")
    const error = await client.updateCompose({ composeId: "c1", env: "A=s3cr3t" }).catch((e) => e)
    expect(error.message).toStartWith("dokploy POST /api/compose.update failed with HTTP 400")
    expect(error.message).not.toContain("s3cr3t")
  })

  test("compose.one's command is read with the rest of the compose", async () => {
    const client = answering(200, '{"composeId":"c1","command":"compose -p x up -d"}')
    expect((await client.getCompose("c1")).command).toBe("compose -p x up -d")
  })

  test("an answer that is not JSON throws without quoting it", async () => {
    const error = await answering(200, '{"env":"A=s3cr3t').getCompose("c1").catch((e) => e)
    expect(error.message).toBe("dokploy GET /api/compose.one answered HTTP 200 with a body that is not JSON")
    expect(error.cause).toBeUndefined()
  })
})
