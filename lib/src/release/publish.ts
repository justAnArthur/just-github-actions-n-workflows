import type { TagSpec } from "../git/tag-n-push"

// the workflow that publishes each deploy target of a release tag. bump-version
// dispatches every installed workflow that runs on the tag; each one acts only when
// the tag's annotation names its target.
export const PUBLISH_WORKFLOWS: Record<string, string> = {
  npm: "publish-npm-on-tag.yml",
  crates: "publish-crates-on-tag.yml",
  "swift-mirror": "publish-swift-mirror-on-tag.yml",
  maven: "publish-maven-central-on-tag.yml",
  docker: "publish-docker-on-tag.yml",
  vercel: "deploy-vercel-on-tag.yml"
}

export type PlannedPublish = { tag: string; target: string; workflow: string | undefined }

export function planPublishes(tags: TagSpec[]): PlannedPublish[] {
  return tags.flatMap((t) =>
    (t.annotation?.deployTargets ?? []).map((target) => ({ tag: t.name, target, workflow: PUBLISH_WORKFLOWS[target] })))
}
