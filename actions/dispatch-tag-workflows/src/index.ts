import { readTagAnnotation } from "@justanarthur/just-github-actions-n-workflows-lib/git/tag-n-push"
import { getEnv, getRequiredEnv, log, setOutput } from "@justanarthur/just-github-actions-n-workflows-lib/github"
import {
  dispatchWorkflow,
  loadWorkflows,
  parseTagList,
  planDispatch,
  pushTagTriggers,
  selectByTarget,
  takesTag,
  undeclaredTargets
} from "@justanarthur/just-github-actions-n-workflows-lib/workflow-dispatch"

log.group("dispatch-tag-workflows")

const tags = parseTagList(getEnv("TAGS"))
const dir = getEnv("WORKFLOWS_DIR") || ".github/workflows"
const dispatched: { tag: string; workflow: string }[] = []
let failures = 0

if (tags.length === 0) {
  log.info("no tags to dispatch")
} else {
  const token = getRequiredEnv("DISPATCH_TOKEN")
  const repository = getRequiredEnv("GITHUB_REPOSITORY")
  const apiUrl = getEnv("GITHUB_API_URL") || "https://api.github.com"
  const workflows = await loadWorkflows(dir)
  log.info(`scanned ${workflows.length} workflow file(s) in ${dir}`)

  const stale = pushTagTriggers(workflows)
  if (stale.length > 0) {
    for (const file of stale) log.error(`${file} has an on.push.tags trigger — remove it: bump-version dispatches the tag workflows, so a tag push would start it twice`)
    log.groupEnd()
    process.exit(1)
  }

  const undeclared = undeclaredTargets(workflows)
  if (undeclared.length > 0) {
    for (const file of undeclared) log.error(`${file} takes a tag but declares no target — add \`env: { RELEASE_TARGET: <npm|docker|vercel|crates|swift-mirror|maven|all> }\``)
    log.groupEnd()
    process.exit(1)
  }

  for (const tag of tags) {
    // the targets are read once per tag, with the parser resolve-tag-meta uses
    // the bump created and annotated every tag it passes here: no annotation means the read failed
    const annotation = await readTagAnnotation(tag)
    if (!annotation) {
      log.error(`${tag}: no deploy-target annotation found (the tag is missing, or was created without one) — its tag workflows were not started; run them by hand with the tag as input`)
      failures++
      continue
    }
    const { selected: triggered, skipped } = selectByTarget(workflows, annotation.deployTargets)
    log.info(
      `${tag}: targets ${annotation.deployTargets.join(", ") || "(none)"}; ` +
      `skipped ${skipped.map((w) => w.file).join(", ") || "(none)"}`
    )
    if (triggered.length === 0) {
      log.info(`${tag}: no installed workflow serves it`)
      continue
    }

    for (const workflow of triggered) {
      const plan = planDispatch(workflow, tag)
      if (!plan) {
        log.warn(
          `${workflow.file} takes a tag but can't be dispatched ` +
          `(its only required workflow_dispatch input must be "tag") — it will not run for ${tag}`
        )
        failures++
        continue
      }

      try {
        await dispatchWorkflow({ apiUrl, repository, token, file: plan.file, ref: tag, inputs: plan.inputs })
        dispatched.push({ tag, workflow: plan.file })
        log.info(`${tag}: dispatched ${plan.file}`)
      } catch (err) {
        log.error(`${tag}: ${err instanceof Error ? err.message : err}`)
        failures++
      }
    }
  }
}

setOutput("dispatched", JSON.stringify(dispatched))
log.groupEnd()

if (failures > 0) {
  log.error(`${failures} tag workflow(s) could not be started — dispatch them manually with the tag as input`)
  process.exit(1)
}
