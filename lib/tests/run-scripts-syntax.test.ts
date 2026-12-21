import { afterAll, describe, expect, test } from "bun:test"
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"

// a bash syntax error in a `run:` step (an apostrophe inside "${x:-it's}") fails the step only
// when it runs, on a real release. `${{ }}` is replaced by a word, as GitHub does before bash.
const root = join(import.meta.dir, "..", "..")
const scratch = mkdtempSync(join(tmpdir(), "run-syntax-"))
afterAll(() => rmSync(scratch, { recursive: true }))

type Step = { name?: string; run?: string; shell?: string }

function files(): string[] {
  const workflows = readdirSync(join(root, "workflows")).filter((f) => /\.ya?ml$/.test(f)).map((f) => join(root, "workflows", f))
  const actions = readdirSync(join(root, "actions")).map((a) => join(root, "actions", a, "action.yml"))
  return [...workflows, ...actions]
}

function stepsOf(doc: any): Step[] {
  if (doc.runs?.steps) return doc.runs.steps
  return Object.values<any>(doc.jobs ?? {}).flatMap((job) => job.steps ?? [])
}

const isBash = (shell?: string) => shell === undefined || /^bash\b/.test(shell)

describe("run scripts parse with bash", () => {
  for (const file of files()) {
    const doc = Bun.YAML.parse(readFileSync(file, "utf-8")) as any
    const steps = stepsOf(doc).filter((s) => s.run && isBash(s.shell))
    if (steps.length === 0) continue

    test(relative(root, file), () => {
      const failures: string[] = []
      steps.forEach((step, i) => {
        const script = join(scratch, `${i}.sh`)
        writeFileSync(script, step.run!.replace(/\$\{\{[\s\S]*?\}\}/g, "X"))
        const result = Bun.spawnSync(["bash", "-n", script])
        if (result.exitCode !== 0) failures.push(`step "${step.name ?? i}": ${result.stderr.toString().trim()}`)
      })
      expect(failures).toEqual([])
    })
  }
})
