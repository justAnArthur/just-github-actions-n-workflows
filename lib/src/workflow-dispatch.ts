import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import { ALL_TARGETS, DEPLOY_TARGETS, RELEASE_TARGET_ENV } from "./git/deploy-targets"

export type TagWorkflow = {
  file: string
  on: Record<string, any>
  // `env.RELEASE_TARGET` of the file: the deploy target it serves, or "all"
  target?: string
}

export type DispatchPlan = {
  file: string
  inputs: Record<string, string>
}

export function parseTagList(raw: string): string[] {
  const text = raw.trim()
  if (!text) return []
  if (text.startsWith("[")) {
    const parsed = JSON.parse(text)
    if (!Array.isArray(parsed)) throw new Error(`expected a JSON array of tags, got: ${text}`)
    return parsed.map(String).map((t) => t.trim()).filter(Boolean)
  }
  return text.split(/[\n,]/).map((t) => t.trim()).filter(Boolean)
}

export function normalizeOn(on: unknown): Record<string, any> {
  if (typeof on === "string") return { [on]: null }
  if (Array.isArray(on)) return Object.fromEntries(on.map((e) => [String(e), null]))
  if (on && typeof on === "object") return on as Record<string, any>
  return {}
}

// tag workflows that still start on a tag push: with dispatch the only way a tag workflow
// starts, such a trigger would start it a second time. a workflow without a `tag` input
// isn't a tag workflow, and its own tag trigger is none of the release's business
export function pushTagTriggers(workflows: TagWorkflow[]): string[] {
  return workflows.filter((w) => takesTag(w) && w.on.push?.tags !== undefined).map((w) => w.file)
}

// tag workflows that declare no known target (a deploy target or "all"): dispatch can't
// tell which tags they serve
export function undeclaredTargets(workflows: TagWorkflow[]): string[] {
  const known: string[] = [...DEPLOY_TARGETS, ALL_TARGETS]
  return workflows.filter(takesTag).filter((w) => !known.includes(w.target ?? "")).map((w) => w.file)
}

// the tag workflows a tag starts: those serving one of its deploy targets, plus the "all" ones.
// a tag without an annotation (legacy) starts every tag workflow; each one's own gate decides.
export function selectByTarget(
  workflows: TagWorkflow[],
  deployTargets: string[] | null
): { selected: TagWorkflow[]; skipped: TagWorkflow[] } {
  const selected: TagWorkflow[] = []
  const skipped: TagWorkflow[] = []
  for (const w of workflows.filter(takesTag)) {
    const serves = deployTargets === null || w.target === ALL_TARGETS || deployTargets.includes(w.target ?? "")
    ;(serves ? selected : skipped).push(w)
  }
  return { selected, skipped }
}

// a tag workflow is any workflow that can be dispatched with a `tag` input
export function takesTag(workflow: TagWorkflow): boolean {
  return "tag" in (workflow.on.workflow_dispatch?.inputs ?? {})
}

export function planDispatch(workflow: TagWorkflow, tag: string): DispatchPlan | null {
  if (!takesTag(workflow)) return null
  const declared: Record<string, any> = workflow.on.workflow_dispatch.inputs

  const unsatisfied = Object.entries(declared).filter(
    ([name, spec]) => name !== "tag" && spec?.required === true && spec?.default === undefined
  )
  if (unsatisfied.length > 0) return null

  return { file: workflow.file, inputs: { tag } }
}

export async function loadWorkflows(dir: string): Promise<TagWorkflow[]> {
  let entries: string[]
  try {
    entries = await readdir(dir)
  } catch {
    return []
  }

  const workflows: TagWorkflow[] = []
  for (const file of entries.filter((f) => /\.ya?ml$/.test(f)).sort()) {
    try {
      const doc = Bun.YAML.parse(await readFile(join(dir, file), "utf8")) as any
      workflows.push({ file, on: normalizeOn(doc?.on ?? doc?.true), target: doc?.env?.[RELEASE_TARGET_ENV] })
    } catch {
      // an unparseable file can't be a running workflow either
    }
  }
  return workflows
}

export async function dispatchWorkflow(opts: {
  apiUrl: string
  repository: string
  token: string
  file: string
  ref: string
  inputs: Record<string, string>
}): Promise<void> {
  const url = `${opts.apiUrl}/repos/${opts.repository}/actions/workflows/${encodeURIComponent(opts.file)}/dispatches`
  const response = await fetch(url, {
    method: "POST",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${opts.token}`,
      "Content-Type": "application/json",
      "X-GitHub-Api-Version": "2022-11-28"
    },
    body: JSON.stringify({ ref: opts.ref, inputs: opts.inputs })
  })

  if (!response.ok) {
    throw new Error(`dispatch of ${opts.file} @ ${opts.ref} failed: ${response.status} ${await response.text()}`)
  }
}
