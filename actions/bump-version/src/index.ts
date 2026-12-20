import { SEMVER, detectChannel } from "@justanarthur/just-github-actions-n-workflows-lib/version/calculate-semver"
import { getManifestSearchDir } from "@justanarthur/just-github-actions-n-workflows-lib/manifests"
import { deletePrereleaseImages, manifestNameToImageName, retainedTags } from "@justanarthur/just-github-actions-n-workflows-lib/ghcr/delete-canary-images"
import { parseSemver } from "@justanarthur/just-github-actions-n-workflows-lib/version/parse-semver"
import { log, setOutput } from "@justanarthur/just-github-actions-n-workflows-lib/github"
import { releaseChannelFor } from "@justanarthur/just-github-actions-n-workflows-lib/settings"
import { GITHUB_ACTIONS_BOT, withCoAuthors, type CoAuthor } from "@justanarthur/just-github-actions-n-workflows-lib/git/co-authors"
import {
  StrandedReleaseError,
  applyRelease,
  loadReleaseContext,
  memberVersions,
  planManual,
  planPrereleaseAfterStable,
  planPush,
  planPublishes,
  planStable,
  readPushCommits,
  unitLastStable,
  unitsByNames,
  withCascade,
  type DependencyUpdate,
  type PlannedRelease,
  type ReleaseUnit
} from "@justanarthur/just-github-actions-n-workflows-lib/release"

const coAuthor: CoAuthor = {
  name: process.env.CO_AUTHOR_NAME || GITHUB_ACTIONS_BOT.name,
  email: process.env.CO_AUTHOR_EMAIL || GITHUB_ACTIONS_BOT.email,
}

log.group("bump-manifest-versions")
log.info("starting version bump process...")

const dir = getManifestSearchDir()
log.info(`manifest search directory: ${dir}`)

const ctx = await loadReleaseContext(dir)
log.info(`discovered manifests: ${ctx.manifests.map((m) => m.name)}`)
for (const unit of ctx.units.filter((u) => u.group)) {
  log.info(`release group ${unit.name}: ${unit.members.map((m) => `${m.name}@${m.version}`).join(", ")}`)
}

const bumpToCalculatedStableEnv =
  process.env.BUMP_TO_CALCULATED_STABLE_VERSION?.toLowerCase() === "true"

const [bumpTypeEnv, bumpStableOrCanary] = process.env.BUMP_TYPE_N_STABLE_OR_CANARY
  ? process.env.BUMP_TYPE_N_STABLE_OR_CANARY.split(":").map((s) => s.trim())
  : [null, null]

const handleBumpManifestNamesEnv = process.env.BUMP_MANIFEST_NAMES
  ? process.env.BUMP_MANIFEST_NAMES.split(",").map((s) => s.trim()).filter(Boolean)
  : null

log.debug(`bump-to-stable: ${bumpToCalculatedStableEnv}`)
log.debug(`bump-type: ${bumpTypeEnv}, channel: ${bumpStableOrCanary}`)
log.debug(`manifest filter: ${handleBumpManifestNamesEnv}`)

const prereleaseChannel = process.env.BUMP_PRERELEASE_CHANNEL?.trim() || "canary"
log.debug(`prerelease channel: ${prereleaseChannel}`)

// a name of any member selects its whole group
const selectedUnits: ReleaseUnit[] =
  handleBumpManifestNamesEnv && handleBumpManifestNamesEnv.length > 0
    ? unitsByNames(ctx, handleBumpManifestNamesEnv)
    : ctx.units

let plan: PlannedRelease[] = []
let channel: string | undefined

if (bumpToCalculatedStableEnv) {
  // --- strategy 1: stable from history ---
  log.group("bumping to calculated stable versions...")
  plan = await planStable(ctx, selectedUnits)
  channel = "stable"
  log.groupEnd()
} else if ((bumpTypeEnv || bumpStableOrCanary) && handleBumpManifestNamesEnv) {
  // --- strategy 2: manual dispatch ---
  log.group("bumping based on manual dispatch inputs...")
  const level = bumpTypeEnv ? (SEMVER as any)[bumpTypeEnv.toUpperCase()] : undefined
  channel = bumpStableOrCanary || undefined
  const lastStable = new Map<ReleaseUnit, string>()
  if (channel === "stable") {
    for (const unit of selectedUnits) {
      const found = await unitLastStable(unit, ctx.rootDir)
      if (found.version) lastStable.set(unit, found.version)
    }
  }
  plan = planManual(selectedUnits, level, channel, lastStable)
  log.groupEnd()
} else if (process.env.GITHUB_EVENT) {
  // --- strategy 3: push-triggered ---
  log.group("bumping based on push commits...")
  const githubEvent = JSON.parse(process.env.GITHUB_EVENT)

  // only push events carry commits; a caller started some other way bumps nothing
  const commits = await readPushCommits(githubEvent, ctx.rootDir)
  const branch = process.env.GITHUB_REF_NAME ?? ""
  channel = releaseChannelFor(ctx.settings, branch)
  log.info(channel ? `${branch} releases on ${channel} (release.branches)` : `${branch}: channel of each manifest's version`)

  const pushed = planPush(ctx, commits, channel)
  for (const manifest of pushed.unversioned) log.info(`${manifest.name}: no version field, skipping`)
  plan = pushed.plan
  log.groupEnd()
}

// dependents in the repo whose range no longer admits a new version follow at patch
const cascaded = await withCascade(ctx, plan, channel)
plan = cascaded.plan
const dependencyUpdates: DependencyUpdate[] = cascaded.updates

for (const p of plan) {
  const members = p.unit.group ? ` (group: ${p.unit.members.map((m) => m.name).join(", ")})` : ""
  log.info(`${p.unit.name}: ${p.from} → ${p.version} [${p.reasons.join(", ")}]${members}`)
}

// --- write versions → commit → tag ---

const released = memberVersions(plan)
log.info(`versions to apply: ${released.map(([m, v]) => `${m.name}@${v}`).join(", ") || "(none)"}`)
for (const u of dependencyUpdates) log.info(`${u.manifest.name}: ${u.dependency} → ${u.range}`)

// members in a submodule are pushed there first; then one atomic push of the bump
// commit and every member's tag
let tags: Awaited<ReturnType<typeof applyRelease>> = []
try {
  tags = await applyRelease(plan, {
    dir,
    rootDir: ctx.rootDir,
    dependencyUpdates,
    message: withCoAuthors(
      "chore[skip bump]: bumping stable release versions for " + released.map(([m]) => m.name).join(", "),
      [coAuthor]
    )
  })
} catch (err) {
  if (err instanceof StrandedReleaseError) {
    for (const line of err.message.split("\n")) log.error(line)
  }
  throw err
}
if (tags.length > 0) setOutput("tags", JSON.stringify(tags.map((t) => t.name)))
for (const t of tags) {
  log.info(`tagged ${t.name} (deployTargets: ${t.annotation!.deployTargets.join(", ") || "none"})`)
}
for (const p of planPublishes(tags)) {
  log.info(`publish ${p.tag} → ${p.target} (${p.workflow ?? "no toolkit workflow for this target"})`)
}

// --- post-stable: advance to next prerelease ---

if (bumpToCalculatedStableEnv && plan.length !== 0) {
  log.group(`creating next ${prereleaseChannel} versions after stable release...`)
  const next = planPrereleaseAfterStable(plan, prereleaseChannel)
  for (const p of next) log.info(`${p.unit.name}: ${p.from} → ${p.version} (${prereleaseChannel})`)

  await applyRelease(next, {
    dir,
    tag: false,
    message: withCoAuthors(
      `chore[skip bump]: bumping ${prereleaseChannel} versions after stable release for ` +
      memberVersions(next).map(([m]) => m.name).join(", "),
      [coAuthor]
    )
  })

  log.info(`committed ${prereleaseChannel} version bump (no tags created)`)
  log.groupEnd()
}

// --- cleanup: delete old prerelease docker images from ghcr ---

if (bumpToCalculatedStableEnv && released.length !== 0) {
  const token = process.env.GITHUB_TOKEN
  const repo = process.env.GITHUB_REPOSITORY

  if (token && repo) {
    const [owner, repositoryName] = repo.split("/")

    for (const [manifest, stableVersion] of released) {
      // the channel the promoted version was on; other channels keep their images
      const channel = detectChannel(parseSemver(manifest.version)?.prerelease ?? null) ?? prereleaseChannel
      const major = parseSemver(stableVersion)?.major

      const imageSuffix = manifestNameToImageName(manifest.name)
      if (!imageSuffix) {
        log.info(`skipping prerelease cleanup for "${manifest.name}" — could not derive image name`)
        continue
      }

      const imageName = `${repositoryName}/${imageSuffix}`
      try {
        await deletePrereleaseImages(owner, imageName, token, { channel, major, retain: retainedTags(ctx.settings.release?.retain, imageSuffix) })
      } catch (err) {
        log.error(`failed to clean prerelease images for ${manifest.name}: ${err}`)
      }
    }
  } else {
    log.info("GITHUB_TOKEN or GITHUB_REPOSITORY not set, skipping prerelease image cleanup")
  }
}

log.info("bump-version complete")
log.groupEnd()
