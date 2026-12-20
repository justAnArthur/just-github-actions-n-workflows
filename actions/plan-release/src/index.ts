import { getManifestSearchDir } from "@justanarthur/just-github-actions-n-workflows-lib/manifests"
import { getEnv, getRequiredEnv, setOutput } from "@justanarthur/just-github-actions-n-workflows-lib/github"
import { planReleaseRange } from "@justanarthur/just-github-actions-n-workflows-lib/release"

const plan = JSON.stringify(await planReleaseRange(getRequiredEnv("PLAN_BASE"), getEnv("PLAN_HEAD", "HEAD"), getManifestSearchDir()))
console.log(plan)
setOutput("plan", plan)
