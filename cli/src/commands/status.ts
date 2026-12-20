import { Command, Flags, ux } from "@oclif/core"
import { existsSync } from "node:fs"
import { resolve as resolvePath } from "node:path"

import { checkInstall } from "../checkInstall.js"
import { fetchTags } from "../github.js"
import { readLockfile } from "../lockfile.js"

export default class Status extends Command {
  static override description = "Show the status of installed workflows"

  static override examples = [
    "<%= config.bin %> status",
    "<%= config.bin %> status --ref v2.0.0",
    "<%= config.bin %> status --check",
    "<%= config.bin %> status --cwd /path/to/target-repo",
  ]

  static override flags = {
    ref: Flags.string({
      description: "Compare against this ref instead of the latest tag",
    }),
    check: Flags.boolean({
      description: "CI mode: exit 1 unless installed workflows match the lock and every toolkit pin is the locked ref",
      exclusive: ["ref"],
    }),
    cwd: Flags.string({
      description: "Target repo directory. Defaults to the current working directory.",
    }),
  }

  async run(): Promise<void> {
    const { flags } = await this.parse(Status)
    const cwd = this.resolveCwd(flags.cwd)

    const lock = readLockfile(cwd)

    if (flags.check) {
      if (!lock || Object.keys(lock.workflows).length === 0) {
        this.error("no workflows installed — run `init` first.", { exit: 1 })
      }
      const problems = await checkInstall(cwd, lock)
      if (problems.length > 0) {
        for (const problem of problems) this.log(`  ${ux.colorize("red", "✗")} ${problem}`)
        this.error(`${problems.length} mismatch(es) against ${lock.ref}`, { exit: 1 })
      }
      this.log(ux.colorize("green", `\n  all ${Object.keys(lock.workflows).length} workflow(s) match ${lock.ref}.\n`))
      return
    }

    if (!lock || Object.keys(lock.workflows).length === 0) {
      this.log(ux.colorize("yellow", "\n  no workflows installed — run `init` first.\n"))
      return
    }

    const tags = await fetchTags()
    const targetRef = flags.ref ?? (tags.length > 0 ? tags[0].tag : null)

    if (!targetRef) {
      this.log(ux.colorize("yellow", "\n  no published versions found.\n"))
      return
    }

    const entries = Object.values(lock.workflows)

    this.log()
    this.log(ux.colorize("bold", "  installed workflows"))
    this.log(ux.colorize("dim", `  latest: ${targetRef}\n`))

    let outdatedCount = 0

    for (const entry of entries) {
      const current = entry.ref === targetRef
      const icon = current ? ux.colorize("green", "✓") : ux.colorize("yellow", "⬆")
      const refLabel = current
        ? ux.colorize("green", entry.ref)
        : `${ux.colorize("yellow", entry.ref)} → ${ux.colorize("green", targetRef)}`
      const date = ux.colorize("dim", new Date(entry.installedAt).toLocaleDateString())

      this.log(`  ${icon} ${ux.colorize("cyan", entry.name.padEnd(28))} ${refLabel.padEnd(50)} ${date}`)

      if (!current) outdatedCount++
    }

    this.log()

    if (outdatedCount > 0) {
      this.log(ux.colorize("yellow", `  ${outdatedCount} workflow(s) can be updated — run \`update\` to upgrade.\n`))
    } else {
      this.log(ux.colorize("green", `  all ${entries.length} workflow(s) are up to date.\n`))
    }
  }

  private resolveCwd(flag?: string): string {
    const cwd = flag ? resolvePath(flag) : process.cwd()
    if (!existsSync(cwd)) {
      this.error(`--cwd path does not exist: ${cwd}`, { exit: 2 })
    }
    return cwd
  }
}

