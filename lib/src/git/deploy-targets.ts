// the deploy targets a release tag's annotation can name, and the one place that maps a
// target to its `publish_<target>` output of resolve-tag-meta
export const DEPLOY_TARGETS = ["npm", "docker", "vercel", "crates", "swift-mirror", "maven"] as const

// what a tag workflow declares in `env.RELEASE_TARGET` when it serves every tag
export const ALL_TARGETS = "all"

// the env var a tag workflow declares its target in
export const RELEASE_TARGET_ENV = "RELEASE_TARGET"

export function publishOutputName(target: string): string {
  return `publish_${target.replace(/-/g, "_")}`
}

export function publishOutputs(deployTargets: string[]): Record<string, string> {
  return Object.fromEntries(DEPLOY_TARGETS.map((t) => [publishOutputName(t), String(deployTargets.includes(t))]))
}
