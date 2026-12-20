import { readFileSync } from "node:fs"
import { getManifestSearchDir } from "@justanarthur/just-github-actions-n-workflows-lib/manifests"
import { getEnv, getRequiredEnv, setOutput } from "@justanarthur/just-github-actions-n-workflows-lib/github"
import { planReleaseRange, pullRequestMergeMessage } from "@justanarthur/just-github-actions-n-workflows-lib/release"

const eventPath = process.env.GITHUB_EVENT_PATH
const merge = eventPath && pullRequestMergeMessage(JSON.parse(readFileSync(eventPath, "utf-8")))
const plan = JSON.stringify(await planReleaseRange(getRequiredEnv("PLAN_BASE"), getEnv("PLAN_HEAD", "HEAD"), getManifestSearchDir(), merge || undefined))
console.log(plan)
setOutput("plan", plan)
