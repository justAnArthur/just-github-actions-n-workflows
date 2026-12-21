import { $ } from "bun"

// --- tag annotation metadata ---

export type TagAnnotation = {
  deployTargets: string[];
}

export type TagSpec = { name: string; annotation?: TagAnnotation }

async function createTag({ name, annotation }: TagSpec): Promise<void> {
  if (annotation) {
    await $`git tag -a ${name} -m ${JSON.stringify(annotation)}`.quiet()
  } else {
    await $`git tag ${name}`.quiet()
  }
}

// creates every tag, then pushes them in one atomic push: either the remote gets all of
// them or none, so a failure never leaves part of a release tagged. a failed push deletes
// the local tags again, so a retry starts clean.
export async function tagAndPushAll(tags: TagSpec[], remote: string = "origin"): Promise<void> {
  if (tags.length === 0) return
  const created: string[] = []
  try {
    for (const tag of tags) {
      await createTag(tag)
      created.push(tag.name)
    }
    const refs = tags.map((t) => `refs/tags/${t.name}`)
    await $`git push --atomic ${remote} ${refs}`.quiet()
  } catch (err) {
    for (const name of created) await $`git tag -d ${name}`.quiet().nothrow()
    throw err
  }
}

// the branch a plain `git push` would update: the upstream's, else the current branch
async function upstreamBranch(): Promise<string | null> {
  const upstream = (await $`git rev-parse --abbrev-ref --symbolic-full-name @{u}`.quiet().nothrow()).text().trim()
  if (upstream && upstream.includes("/")) return upstream.slice(upstream.indexOf("/") + 1)
  const current = (await $`git symbolic-ref --quiet --short HEAD`.quiet().nothrow()).text().trim()
  return current || null
}

// commits `dir`, creates the tags and pushes the branch and every tag in one atomic push:
// the remote gets the bump commit with all of its tags, or nothing. a failed push deletes
// the local tags again (the commit stays, for a rerun to reset).
export async function commitTagAndPushAtomic(dir: string, message: string, tags: TagSpec[], remote: string = "origin"): Promise<void> {
  await $`git add ${dir}`.quiet()
  await $`git commit -m ${message}`.quiet()
  const branch = await upstreamBranch()
  if (!branch) throw new Error("no branch to push the bump commit to (detached HEAD without an upstream)")
  const created: string[] = []
  try {
    for (const tag of tags) {
      await createTag(tag)
      created.push(tag.name)
    }
    const refs = [`HEAD:refs/heads/${branch}`, ...tags.map((t) => `refs/tags/${t.name}`)]
    await $`git push --atomic ${remote} ${refs}`.quiet()
  } catch (err) {
    for (const name of created) await $`git tag -d ${name}`.quiet().nothrow()
    throw err
  }
}

export async function tagAndPush(tagName: string, annotation?: TagAnnotation): Promise<void> {
  await tagAndPushAll([{ name: tagName, annotation }])
}

// null: the tag has no annotation with deploy targets (a legacy tag, or no such tag). a git
// failure throws.
export async function readTagAnnotation(
  tagName: string
): Promise<TagAnnotation | null> {
  const result = await $`git tag -l --format=${"%(contents)"} ${tagName}`.quiet()
  const text = result.text().trim()
  if (!text) return null
  try {
    const parsed = JSON.parse(text)
    return parsed && Array.isArray(parsed.deployTargets) ? (parsed as TagAnnotation) : null
  } catch {
    // a plain-text annotation of a legacy tag
    return null
  }
}
