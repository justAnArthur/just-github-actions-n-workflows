import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const workflow = Bun.YAML.parse(readFileSync(join(import.meta.dir, "..", "..", "workflows", "bump-version.yml"), "utf-8")) as any
const steps: any[] = workflow.jobs["bump-version"].steps
const step = (name: string) => steps.find((s) => s.name === name)

describe("bump-version.yml deploy key", () => {
  test("workflow_call declares the optional secret", () => {
    expect(workflow.on.workflow_call.secrets.RELEASE_DEPLOY_KEY.required).toBe(false)
  })

  test("checkout pushes with it over ssh", () => {
    expect(step("Checkout repo").with["ssh-key"]).toBe("${{ secrets.RELEASE_DEPLOY_KEY }}")
  })

  test("dispatch is skipped in key mode, which starts the tag workflows itself", () => {
    expect(workflow.jobs["bump-version"].env.RELEASE_PUSH_BY_KEY).toBe("${{ secrets.RELEASE_DEPLOY_KEY != '' }}")
    expect(step("Dispatch tag-triggered workflows").if).toContain("env.RELEASE_PUSH_BY_KEY != 'true'")
  })
})
