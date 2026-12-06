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

  const order: CratePublish[] = []
  const state = new Map<string, "visiting" | "done">()

  const visit = (name: string, chain: string[]) => {
    if (state.get(name) === "done") return
    if (state.get(name) === "visiting") throw new Error(`path dependency cycle: ${[...chain, name].join(" -> ")}`)
    state.set(name, "visiting")
    const pkg = byName.get(name)!
    for (const dep of pkg.dependencies) {
      if (!dep.path || dep.kind === "dev" || !byName.has(dep.name)) continue
      visit(dep.name, [...chain, name])
    }
    state.set(name, "done")
    const publishable = pkg.publish === null || pkg.publish.includes("crates-io")
    order.push({ name, version: pkg.version, publishable })
  }

  visit(target, [])
  return order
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
