import { afterAll, describe, expect, test } from "bun:test"
import { publishOutputName, publishOutputs } from "../src/git/deploy-targets"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import {
  dispatchWorkflow,
  loadWorkflows,
  normalizeOn,
  parseTagList,
  planDispatch,
  pushTagTriggers,
  selectByTarget,
  takesTag,
  undeclaredTargets
} from "../src/workflow-dispatch"

const TEMPLATES = join(import.meta.dir, "..", "..", "workflows")
const SCOPED = "@scope/pkg@1.2.3"

describe("parseTagList", () => {
  test("reads a JSON array", () => {
    expect(parseTagList('["@a/b@1.0.0","c@2.0.0"]')).toEqual(["@a/b@1.0.0", "c@2.0.0"])
  })

  test("reads comma and newline separated lists", () => {
    expect(parseTagList("a@1.0.0, b@2.0.0\nc@3.0.0\n")).toEqual(["a@1.0.0", "b@2.0.0", "c@3.0.0"])
  })

  test("empty input yields no tags", () => {
    expect(parseTagList("")).toEqual([])
    expect(parseTagList("[]")).toEqual([])
  })
})

describe("takesTag", () => {
  test("a workflow takes a tag when workflow_dispatch declares a tag input", () => {
    expect(takesTag({ file: "x.yml", on: normalizeOn({ workflow_dispatch: { inputs: { tag: { required: true } } } }) })).toBe(true)
  })

  test("push tag filters, a bare dispatch and other inputs do not count", () => {
    expect(takesTag({ file: "x.yml", on: normalizeOn({ push: { tags: ["**@*"] } }) })).toBe(false)
    expect(takesTag({ file: "x.yml", on: normalizeOn({ workflow_dispatch: null }) })).toBe(false)
    expect(takesTag({ file: "x.yml", on: normalizeOn({ workflow_dispatch: { inputs: { env: {} } } }) })).toBe(false)
  })
})

describe("pushTagTriggers", () => {
  test("names the workflows that still start on a tag push", () => {
    const workflows = [
      { file: "a.yml", on: normalizeOn({ push: { tags: ["**@*"] }, workflow_dispatch: { inputs: { tag: {} } } }) },
      { file: "b.yml", on: normalizeOn({ push: { branches: ["main"] } }) },
      { file: "c.yml", on: normalizeOn({ workflow_dispatch: { inputs: { tag: {} } } }) }
    ]
    expect(pushTagTriggers(workflows)).toEqual(["a.yml"])
  })

  test("leaves a workflow without a tag input alone, whatever its tag trigger", () => {
    const ci = { file: "ci.yml", on: normalizeOn({ push: { tags: ["v*"] } }) }
    expect(pushTagTriggers([ci])).toEqual([])
  })
})

describe("selection by target", () => {
  const dispatchable = (file: string, target?: string) => ({
    file, target, on: normalizeOn({ workflow_dispatch: { inputs: { tag: { required: true } } } })
  })
  const workflows = [dispatchable("npm.yml", "npm"), dispatchable("docker.yml", "docker"), dispatchable("release.yml", "all")]

  test("starts the workflows of the tag's targets, plus the all ones", () => {
    const { selected, skipped } = selectByTarget(workflows, ["npm"])
    expect(selected.map((w) => w.file)).toEqual(["npm.yml", "release.yml"])
    expect(skipped.map((w) => w.file)).toEqual(["docker.yml"])
  })

  test("a tag with no targets starts only the all ones", () => {
    expect(selectByTarget(workflows, []).selected.map((w) => w.file)).toEqual(["release.yml"])
  })

  test("names a tag workflow that declares no known target", () => {
    expect(undeclaredTargets([...workflows, dispatchable("x.yml"), dispatchable("y.yml", "pypi")])).toEqual(["x.yml", "y.yml"])
  })
})

describe("planDispatch", () => {
  test("passes the tag input", () => {
    const on = normalizeOn({ workflow_dispatch: { inputs: { tag: { required: true } } } })
    expect(planDispatch({ file: "x.yml", on }, SCOPED)).toEqual({ file: "x.yml", inputs: { tag: SCOPED } })
  })

  test("refuses when another required input has no default", () => {
    const on = normalizeOn({ workflow_dispatch: { inputs: { tag: { required: true }, env: { required: true } } } })
    expect(planDispatch({ file: "x.yml", on }, SCOPED)).toBeNull()
  })

  test("refuses a workflow without a tag input, whatever its push filter says", () => {
    expect(planDispatch({ file: "x.yml", on: normalizeOn({ push: { tags: ["*@*"] }, workflow_dispatch: null }) }, SCOPED)).toBeNull()
    expect(planDispatch({ file: "x.yml", on: normalizeOn({ push: { tags: ["*@*"] } }) }, SCOPED)).toBeNull()
  })
})

describe("toolkit templates", () => {
  test("every tag workflow template is selected and dispatchable with the tag", async () => {
    const workflows = await loadWorkflows(TEMPLATES)
    const plans = workflows
      .filter(takesTag)
      .map((w) => planDispatch(w, SCOPED))

    expect(plans.map((p) => p?.file).sort()).toEqual([
      "deploy-on-release.yml",
      "deploy-vercel-on-tag.yml",
      "publish-crates-on-tag.yml",
      "publish-docker-on-tag.yml",
      "publish-maven-central-on-tag.yml",
      "publish-npm-on-tag.yml",
      "publish-swift-mirror-on-tag.yml",
      "release-on-tag.yml"
    ])
    for (const plan of plans) expect(plan!.inputs).toEqual({ tag: SCOPED })
  })

  test("a missing workflows directory yields nothing", async () => {
    expect(await loadWorkflows(join(TEMPLATES, "does-not-exist"))).toEqual([])
  })
})

describe("dispatchWorkflow", () => {
  const requests: { path: string; auth: string | null; body: any }[] = []
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const path = new URL(req.url).pathname
      requests.push({ path, auth: req.headers.get("authorization"), body: await req.json() })
      return path.includes("missing.yml")
        ? new Response("Not Found", { status: 404 })
        : new Response(null, { status: 204 })
    }
  })
  const apiUrl = `http://localhost:${server.port}`
  afterAll(() => server.stop(true))

  test("posts the tag ref and inputs to the dispatch endpoint", async () => {
    await dispatchWorkflow({
      apiUrl, repository: "o/r", token: "t", file: "publish-npm-on-tag.yml", ref: SCOPED, inputs: { tag: SCOPED }
    })
    expect(requests.at(-1)).toEqual({
      path: "/repos/o/r/actions/workflows/publish-npm-on-tag.yml/dispatches",
      auth: "Bearer t",
      body: { ref: SCOPED, inputs: { tag: SCOPED } }
    })
  })

  test("throws on a non-2xx response", async () => {
    await expect(
      dispatchWorkflow({ apiUrl, repository: "o/r", token: "t", file: "missing.yml", ref: SCOPED, inputs: {} })
    ).rejects.toThrow(/404/)
  })
})

describe("tag workflows", () => {
  const dirs = [TEMPLATES, join(import.meta.dir, "..", "..", ".github", "workflows")]

  // dispatch is the only way a tag workflow starts: a tag pushed by a person or a deploy key
  // would start it a second time, and GitHub creates no tag events for a push of over three tags
  for (const dir of dirs) {
    test(`none in ${dir.split("/").slice(-2).join("/")} has a push.tags trigger, each takes a tag`, async () => {
      const tagWorkflows = (await loadWorkflows(dir)).filter((w) => w.file.endsWith("-on-tag.yml") || w.file === "deploy-on-release.yml")
      expect(tagWorkflows.length).toBeGreaterThan(0)
      for (const w of tagWorkflows) {
        expect(w.on.push?.tags, w.file).toBeUndefined()
        expect(takesTag(w), w.file).toBe(true)
        expect(w.on.workflow_dispatch.inputs.tag.required, w.file).toBe(true)
      }
    })
  }

  test("every tag workflow declares a known target", async () => {
    for (const dir of dirs) expect(undeclaredTargets(await loadWorkflows(dir))).toEqual([])
    const targets = (await loadWorkflows(TEMPLATES)).filter(takesTag).map((w) => [w.file, w.target])
    expect(Object.fromEntries(targets)).toEqual({
      "deploy-on-release.yml": "docker",
      "deploy-vercel-on-tag.yml": "vercel",
      "publish-crates-on-tag.yml": "crates",
      "publish-docker-on-tag.yml": "docker",
      "publish-maven-central-on-tag.yml": "maven",
      "publish-npm-on-tag.yml": "npm",
      "publish-swift-mirror-on-tag.yml": "swift-mirror",
      "release-on-tag.yml": "all"
    })
  })

  test("each workflow's gate reads the output of its RELEASE_TARGET; all has no publish gate", async () => {
    for (const w of (await loadWorkflows(TEMPLATES)).filter(takesTag)) {
      const text = readFileSync(join(TEMPLATES, w.file), "utf-8")
      if (w.target === "all") {
        expect(text, w.file).not.toMatch(/outputs\.publish_/)
      } else {
        expect(text, w.file).toContain(`outputs.${publishOutputName(w.target!)} `)
      }
    }
  })

  // resolve-tag-meta reads the tag with git: outside a checkout it fails
  test("every job checks out before it resolves the tag", async () => {
    for (const dir of dirs) {
      for (const file of (await loadWorkflows(dir)).filter(takesTag).map((w) => w.file)) {
        const doc = Bun.YAML.parse(readFileSync(join(dir, file), "utf-8")) as any
        for (const [name, job] of Object.entries<any>(doc.jobs)) {
          const steps: any[] = job.steps ?? []
          const resolve = steps.findIndex((s) => String(s.uses).includes("actions/resolve-tag-meta"))
          if (resolve === -1) continue
          const checkout = steps.findIndex((s) => String(s.uses).startsWith("actions/checkout"))
          expect(checkout, `${file} ${name}`).toBeGreaterThanOrEqual(0)
          expect(checkout, `${file} ${name}`).toBeLessThan(resolve)
        }
      }
    }
  })

  test("bump-version dispatches whenever tags were made, whoever pushed them", () => {
    const wf = Bun.YAML.parse(readFileSync(join(TEMPLATES, "bump-version.yml"), "utf-8")) as any
    const step = wf.jobs["bump-version"].steps.find((s: any) => s.name === "Dispatch tag-triggered workflows")
    expect(step.if).not.toContain("RELEASE_DEPLOY_KEY")
    expect(step.if).not.toContain("RELEASE_PUSH_BY_KEY")
    expect(wf.jobs["bump-version"].env).toBeUndefined()
  })
})

describe("publishOutputs", () => {
  test("one publish_<target> flag per deploy target", () => {
    expect(publishOutputs(["npm", "swift-mirror"])).toEqual({
      publish_npm: "true", publish_docker: "false", publish_vercel: "false",
      publish_crates: "false", publish_swift_mirror: "true", publish_maven: "false"
    })
  })
})
