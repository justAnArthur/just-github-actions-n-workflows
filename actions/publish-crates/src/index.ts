import * as path from "node:path"
import { exec } from "@justanarthur/just-github-actions-n-workflows-lib/exec"
import { getEnv, getRequiredEnv, log } from "@justanarthur/just-github-actions-n-workflows-lib/github"
import { crateVersionExists, cratePublishOrder, type CargoMetadata } from "@justanarthur/just-github-actions-n-workflows-lib/crates"

log.group("publish-crates")

const dir = path.resolve(getRequiredEnv("CRATE_DIR"))
const dryRun = getEnv("DRY_RUN", "false").toLowerCase() === "true"
const manifestPath = path.join(dir, "Cargo.toml")

const metadata = JSON.parse(
  await exec(["cargo", "metadata", "--format-version", "1", "--no-deps", "--manifest-path", manifestPath])
) as CargoMetadata

const target = metadata.packages.find((p) => path.resolve(p.manifest_path) === manifestPath)
if (!target) {
  log.error(`no crate at ${manifestPath}`)
  process.exit(1)
}

const order = cratePublishOrder(metadata, target.name)
log.info(`publish order: ${order.map((c) => `${c.name}@${c.version}`).join(" → ")}`)

const pending = new Set<string>()
for (const crate of order) {
  if (!crate.publishable) {
    log.error(`${crate.name} is not publishable to crates.io (publish = false), but ${target.name} depends on it`)
    process.exit(1)
  }
  if (await crateVersionExists(crate.name, crate.version)) {
    log.info(`${crate.name}@${crate.version} is already on crates.io, skipping`)
    continue
  }

  const args = ["cargo", "publish", "--locked", "-p", crate.name, "--manifest-path", manifestPath]
  if (dryRun) {
    args.push("--dry-run")
    // a dry run can't build against a dependency that is only published in this run
    const deps = metadata.packages.find((p) => p.name === crate.name)!.dependencies
    if (deps.some((d) => d.path && pending.has(d.name))) args.push("--no-verify")
  }
  log.info(`${dryRun ? "[dry run] " : ""}${args.join(" ")}`)
  // cargo waits until crates.io serves the new version before returning, so the next
  // crate in the order resolves it
  const out = await exec(args, { env: { CARGO_TERM_COLOR: "never" } })
  if (out.trim()) log.info(out.trim())
  pending.add(crate.name)
}

log.info(dryRun ? "dry run complete, nothing published" : "published")
log.groupEnd()
