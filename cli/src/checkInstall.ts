import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

import { fetchWorkflowContent, isBranchRef, resolveRefSha } from "./github.js"
import { injectRefComment, TOOLKIT_USES, type Lockfile } from "./lockfile.js"

/** What differs between the repo and what `init` would write at the locked ref; empty when nothing. */
export async function checkInstall(cwd: string, lock: Lockfile): Promise<string[]> {
  const dir = join(cwd, ".github", "workflows")
  if (await isBranchRef(lock.ref)) {
    return [`${lock.ref} is a branch; pin with update --ref <tag|sha>`]
  }
  const sha = await resolveRefSha(lock.ref)
  const problems: string[] = []

  for (const entry of Object.values(lock.workflows)) {
    const path = join(dir, entry.file)
    if (!existsSync(path)) {
      problems.push(`.github/workflows/${entry.file}: missing`)
      continue
    }
    if (entry.ref !== lock.ref) {
      problems.push(`.github/workflows/${entry.file}: installed at ${entry.ref}, the lock is at ${lock.ref}: run update`)
      continue
    }
    const expected = injectRefComment(await fetchWorkflowContent(entry.file, entry.ref), entry.ref, sha)
    if (readFileSync(path, "utf-8") !== expected) {
      problems.push(`.github/workflows/${entry.file}: differs from ${entry.ref}`)
    }
  }

  const workflowFiles = existsSync(dir) ? readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)) : []
  for (const file of workflowFiles) {
    readFileSync(join(dir, file), "utf-8").split("\n").forEach((line, i) => {
      for (const [, , found] of line.matchAll(TOOLKIT_USES)) {
        if (found !== sha) {
          problems.push(`.github/workflows/${file}:${i + 1}: pinned to ${found}, expected ${sha}`)
        }
      }
    })
  }

  return problems
}
