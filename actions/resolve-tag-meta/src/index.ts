import { getRequiredEnv, log, setOutput } from "@justanarthur/just-github-actions-n-workflows-lib/github"
import { cleanTagRef, isPrerelease, prereleaseChannel, moduleFromTag, versionFromTag } from "@justanarthur/just-github-actions-n-workflows-lib/git/tag-utils"
import { exec } from "@justanarthur/just-github-actions-n-workflows-lib/exec"
import { readTagAnnotation } from "@justanarthur/just-github-actions-n-workflows-lib/git/tag-n-push"
import { dockerBuildFor, loadSettings, validateDockerBuild } from "@justanarthur/just-github-actions-n-workflows-lib/settings"

log.group("resolve-tag-meta")

const rawTag = getRequiredEnv("TAG")
const tag = cleanTagRef(rawTag)
log.info(`tag: ${tag}`)

const pkgName = moduleFromTag(tag)
const version = versionFromTag(tag)
const prerelease = isPrerelease(version)
const channel = prereleaseChannel(version)
// every prerelease gets its channel as dist-tag (next, preview, …): never "latest"
const npmTag = channel ?? "latest"

log.info(`package: ${pkgName}`)
log.info(`version: ${version}`)
log.info(`prerelease: ${prerelease}`)
log.info(`channel: ${channel ?? "none"}`)
log.info(`npm tag: ${npmTag}`)

setOutput("tag", tag)
setOutput("pkg_name", pkgName)
setOutput("version", version)
setOutput("npm_tag", npmTag)
setOutput("is_prerelease", String(prerelease))
setOutput("prerelease_channel", channel ?? "")

// a checkout of the tag (or a shallow one) may not have the annotated tag object: fetch
// just that tag, with the checkout's credentials, so the deploy targets decide the skip
// before anything else is fetched
const local = await exec(["git", "rev-parse", "-q", "--verify", `refs/tags/${tag}`]).catch(() => "")
if (!local.trim()) {
  await exec(["git", "fetch", "--quiet", "--no-tags", "--depth=1", "origin", `+refs/tags/${tag}:refs/tags/${tag}`], { timeoutMs: 60_000 })
    .then(() => log.info(`fetched tag ${tag} for its annotation`))
    .catch((err) => log.warn(`could not fetch tag ${tag}: ${err}`))
}

const annotation = await readTagAnnotation(tag)
const deployTargets = annotation?.deployTargets ?? []

log.info(`deploy targets: ${deployTargets.length > 0 ? deployTargets.join(", ") : "(none — legacy tag or no annotation)"}`)

setOutput("deploy_targets", JSON.stringify(deployTargets))
setOutput("publish_npm", String(deployTargets.includes("npm")))
setOutput("publish_docker", String(deployTargets.includes("docker")))
setOutput("publish_vercel", String(deployTargets.includes("vercel")))
setOutput("publish_crates", String(deployTargets.includes("crates")))
setOutput("publish_swift_mirror", String(deployTargets.includes("swift-mirror")))
setOutput("publish_maven", String(deployTargets.includes("maven")))
setOutput("has_annotation", String(annotation !== null))

// build settings from .justactions.yml; secrets in them stay templates
// until render-docker-build fills them in the build job
const settings = await loadSettings(process.cwd())
const dockerErrors = validateDockerBuild(settings)
if (dockerErrors.length > 0) {
  for (const e of dockerErrors) log.error(e)
  process.exit(1)
}
setOutput("docker_build", JSON.stringify(dockerBuildFor(settings, pkgName)))

log.groupEnd()
