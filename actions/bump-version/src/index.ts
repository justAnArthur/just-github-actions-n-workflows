import { parseCommitMessage } from "@justanarthur/just-github-actions-n-workflows-lib/git/conventional-commit-parser"
import { calculateNextSemver, commitItemSemver, SEMVER } from "@justanarthur/just-github-actions-n-workflows-lib/version/calculate-semver"
import type { Manifest } from "@justanarthur/just-github-actions-n-workflows-lib/manifests"
import { findManifestsByScope, findManifests, getManifestSearchDir, updateManifest } from "@justanarthur/just-github-actions-n-workflows-lib/manifests"
import { commitAndPush } from "@justanarthur/just-github-actions-n-workflows-lib/git/commit-n-push"
import { tagAndPushAll, type TagSpec } from "@justanarthur/just-github-actions-n-workflows-lib/git/tag-n-push"
import { findLastStable, getCommitMessagesSince } from "@justanarthur/just-github-actions-n-workflows-lib/git/get-commits-from-the-last-stable"
import { deletePrereleaseImages, manifestNameToImageName } from "@justanarthur/just-github-actions-n-workflows-lib/ghcr/delete-canary-images"
import { detectChannel } from "@justanarthur/just-github-actions-n-workflows-lib/version/calculate-semver"
import { versionFromTag } from "@justanarthur/just-github-actions-n-workflows-lib/git/tag-utils"
import { parseSemver } from "@justanarthur/just-github-actions-n-workflows-lib/version/parse-semver"
import { collectPushBumps, isSkipBump } from "@justanarthur/just-github-actions-n-workflows-lib/version/push-bumps"
import { log, setOutput } from "@justanarthur/just-github-actions-n-workflows-lib/github"
import { loadSettings, releaseChannelFor } from "@justanarthur/just-github-actions-n-workflows-lib/settings"
import { GITHUB_ACTIONS_BOT, withCoAuthors, type CoAuthor } from "@justanarthur/just-github-actions-n-workflows-lib/git/co-authors"

const coAuthor: CoAuthor = {
  name: process.env.CO_AUTHOR_NAME || GITHUB_ACTIONS_BOT.name,
  email: process.env.CO_AUTHOR_EMAIL || GITHUB_ACTIONS_BOT.email,
}

log.group("bump-manifest-versions")
log.info("starting version bump process...")

const dir = getManifestSearchDir()
log.info(`manifest search directory: ${dir}`)

const manifests = await findManifests(dir)
log.info(`discovered manifests: ${manifests.map((m) => m.name)}`)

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

const bumpManifests =
  handleBumpManifestNamesEnv && handleBumpManifestNamesEnv.length > 0
    ? [...new Set(handleBumpManifestNamesEnv.flatMap((name) => {
      const named = findManifestsByScope(manifests, name)
      if (named.length === 0) {
        log.error(`manifest with name "${name}" not found among discovered manifests`)
        throw new Error(`manifest with name "${name}" not found`)
      }
      return named
    }))]
    : manifests

const manifestNextVersions: [Manifest, string][] = []

// --- strategy 1: stable from history ---

if (bumpToCalculatedStableEnv) {
  log.group("bumping to calculated stable versions...")

  // the same rule a push bump uses: unversioned manifests never take a scope
  const versionedManifests = manifests.filter((m) => m.version)

  for (const manifest of bumpManifests) {
    if (!manifest.version) {
      log.info(`${manifest.name}: no version field, skipping`)
      continue
    }

    try {
      const lastStable = await findLastStable(manifest)
      if (!lastStable.commit) log.info(`${manifest.name}: never released as stable, reading its whole history`)
      const commits = (await getCommitMessagesSince(lastStable.commit)).filter((m) => !isSkipBump(m))
      log.info(`${manifest.name}: ${commits.length} commit(s) since last stable`)

      const parsedCommits = commits.map(parseCommitMessage)
      const scopedItems = parsedCommits
        .flatMap((c) => c.items)
        .filter((i) =>
          i.scopes.length > 0 &&
          i.scopes.some((s) => findManifestsByScope(versionedManifests, s).includes(manifest))
        )

      let semver = -1
      for (const item of scopedItems) {
        const level = commitItemSemver(item)
        if (level !== undefined && level > semver) semver = level
      }

      if (semver === -1) {
        log.info(`${manifest.name}: no version bump needed`)
        continue
      }

      const nextVersion = calculateNextSemver(manifest.version, semver, "stable", {
        lastStable: lastStable.tag ? versionFromTag(lastStable.tag) : undefined
      })
      log.info(`${manifest.name}: ${manifest.version} → ${nextVersion}`)
      manifestNextVersions.push([manifest, nextVersion])
    } catch (err) {
      log.error(`error calculating stable version: ${err}`)
      process.exit(1)
    }
  }

  log.groupEnd()

// --- strategy 2: manual dispatch ---

} else if ((bumpTypeEnv || bumpStableOrCanary) && handleBumpManifestNamesEnv) {
  log.group("bumping based on manual dispatch inputs...")

  for (const manifest of bumpManifests) {
    const nextVersion = calculateNextSemver(
      manifest.version,
      bumpTypeEnv ? (SEMVER as any)[bumpTypeEnv.toUpperCase()] : undefined,
      bumpStableOrCanary ? bumpStableOrCanary : undefined
    )
    log.info(`${manifest.name}: ${manifest.version} → ${nextVersion}`)
    manifestNextVersions.push([manifest, nextVersion])
  }

  log.groupEnd()

// --- strategy 3: push-triggered ---

} else if (process.env.GITHUB_EVENT) {
  log.group("bumping based on push commit messages...")

  const githubEvent = JSON.parse(process.env.GITHUB_EVENT)

  // only push events carry commits; a caller started some other way bumps nothing
  const { bumps, unversioned } = collectPushBumps(
    (githubEvent.commits ?? []).map((c: any) => c.message),
    manifests
  )

  for (const manifest of unversioned) {
    log.info(`${manifest.name}: no version field, skipping`)
  }

  const branch = process.env.GITHUB_REF_NAME ?? ""
  const channel = releaseChannelFor(await loadSettings(process.cwd()), branch)
  log.info(channel ? `${branch} releases on ${channel} (release.branches)` : `${branch}: channel of each manifest's version`)

  for (const [manifest, semver] of bumps) {
    const nextVersion = calculateNextSemver(manifest.version, semver, channel)
    log.info(`${manifest.name}: ${manifest.version} → ${nextVersion}`)
    manifestNextVersions.push([manifest, nextVersion])
  }

  log.groupEnd()
}

// --- write versions → commit → tag ---

log.info(
  `versions to apply: ${
    manifestNextVersions.map(([m, v]) => `${m.name}@${v}`).join(", ") || "(none)"
  }`
)

for (const [manifest, newVersion] of manifestNextVersions) {
  await updateManifest((manifest as any).path, newVersion)
  log.info(`updated ${manifest.name} → ${newVersion}`)
}

if (manifestNextVersions.length !== 0) {
  await commitAndPush(
    dir,
    withCoAuthors(
      "chore[skip bump]: bumping stable release versions for " +
      manifestNextVersions.map(([m]) => m.name).join(", "),
      [coAuthor]
    )
  )
  log.info("committed and pushed version bump")
}

const tagSpecs: TagSpec[] = manifestNextVersions.map(([manifest, newVersion]) => ({
  name: `${manifest.name}@${newVersion}`,
  annotation: { deployTargets: manifest.deployTargets ?? [] }
}))

// one atomic push: all of the release's tags reach the remote, or none do
await tagAndPushAll(tagSpecs)
if (tagSpecs.length > 0) setOutput("tags", JSON.stringify(tagSpecs.map((t) => t.name)))
for (const t of tagSpecs) {
  log.info(`tagged ${t.name} (deployTargets: ${t.annotation!.deployTargets.join(", ") || "none"})`)
}

// --- post-stable: advance to next prerelease ---

if (bumpToCalculatedStableEnv && manifestNextVersions.length !== 0) {
  log.group(`creating next ${prereleaseChannel} versions after stable release...`)

  const prereleaseNextVersions: [Manifest, string][] = []

  for (const [manifest, stableVersion] of manifestNextVersions) {
    // the next patch's prerelease, so it sorts above the release (1.7.1 -> 1.7.2-canary.0)
    const nextPrerelease = calculateNextSemver(stableVersion, SEMVER.PATCH, prereleaseChannel)
    log.info(`${manifest.name}: ${stableVersion} → ${nextPrerelease} (${prereleaseChannel})`)
    prereleaseNextVersions.push([manifest, nextPrerelease])
  }

  for (const [manifest, newVersion] of prereleaseNextVersions) {
    await updateManifest((manifest as any).path, newVersion)
  }

  await commitAndPush(
    dir,
    withCoAuthors(
      `chore[skip bump]: bumping ${prereleaseChannel} versions after stable release for ` +
      prereleaseNextVersions.map(([m]) => m.name).join(", "),
      [coAuthor]
    )
  )

  log.info(`committed ${prereleaseChannel} version bump (no tags created)`)
  log.groupEnd()
}

// --- cleanup: delete old prerelease docker images from ghcr ---

if (bumpToCalculatedStableEnv && manifestNextVersions.length !== 0) {
  const token = process.env.GITHUB_TOKEN
  const repo = process.env.GITHUB_REPOSITORY

  if (token && repo) {
    const [owner, repositoryName] = repo.split("/")

    for (const [manifest, stableVersion] of manifestNextVersions) {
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
        await deletePrereleaseImages(owner, imageName, token, { channel, major })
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
