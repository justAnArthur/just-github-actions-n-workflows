import { dependencyOrder } from "./dependency-order"

// what `cargo metadata --format-version 1 --no-deps` says about a workspace's crates
export type CargoMetadata = {
  packages: {
    name: string;
    version: string;
    manifest_path: string;
    /** null: any registry; []: never published */
    publish: string[] | null;
    dependencies: { name: string; kind: string | null; path?: string; req: string }[];
  }[];
}

export type CratePublish = { name: string; version: string; publishable: boolean }

// the crate and every workspace crate it depends on by path (normal and build
// dependencies; cargo drops path-only dev-dependencies when it packages), dependencies
// first: crates.io must have a dependency before it accepts the crate that needs it
export function cratePublishOrder(metadata: CargoMetadata, target: string): CratePublish[] {
  const byName = new Map(metadata.packages.map((p) => [p.name, p]))
  if (!byName.has(target)) throw new Error(`crate ${target} is not in this cargo workspace`)

  const pathDependencies = (name: string) =>
    byName.get(name)!.dependencies.filter((d) => d.path && d.kind !== "dev" && byName.has(d.name)).map((d) => d.name)

  return dependencyOrder(target, pathDependencies, (chain) => {
    throw new Error(`path dependency cycle: ${chain.join(" -> ")}`)
  }).map((name) => {
    const { version, publish } = byName.get(name)!
    return { name, version, publishable: publish === null || publish.includes("crates-io") }
  })
}

// whether crates.io already has this exact version (a rerun, or a dependency published
// by another tag's run of the same release)
export async function crateVersionExists(name: string, version: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const res = await fetchImpl(`https://crates.io/api/v1/crates/${encodeURIComponent(name)}/${encodeURIComponent(version)}`, {
    headers: { "User-Agent": "just-github-actions-n-workflows publish-crates" }
  })
  if (res.status === 200) return true
  if (res.status === 404) return false
  throw new Error(`crates.io answered ${res.status} for ${name}@${version}`)
}
