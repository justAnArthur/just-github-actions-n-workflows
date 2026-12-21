import { appendFileSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { exec } from "@justanarthur/just-github-actions-n-workflows-lib/exec"
import { getEnv, log } from "@justanarthur/just-github-actions-n-workflows-lib/github"
import { gitConfigEnv, submoduleGitConfig, submoduleSshConfig } from "@justanarthur/just-github-actions-n-workflows-lib/git/submodule-credentials"

log.group("checkout-submodules")

const token = getEnv("SUBMODULE_TOKEN")
const sshKey = getEnv("SUBMODULE_SSH_KEY")

if (!existsSync(".gitmodules")) {
  log.info("no .gitmodules, nothing to check out")
} else if (!token && !sshKey) {
  log.info("no submodule token or deploy key given: submodules stay as they are")
} else {
  const urls = (await exec(["git", "config", "-f", ".gitmodules", "--get-regexp", "^submodule\\..*\\.url$"]).catch(() => ""))
    .split("\n").filter(Boolean).map((l) => l.split(/\s+/)[1])

  let sshKeyPath: string | undefined
  if (!token && sshKey) {
    sshKeyPath = join(mkdtempSync(join(process.env.RUNNER_TEMP || tmpdir(), "submodule-key-")), "id")
    writeFileSync(sshKeyPath, sshKey.endsWith("\n") ? sshKey : `${sshKey}\n`, { mode: 0o600 })
    const sshDir = join(homedir(), ".ssh")
    mkdirSync(sshDir, { recursive: true })
    appendFileSync(join(sshDir, "config"), `\n${submoduleSshConfig(sshKeyPath)}`)
  }

  const entries = submoduleGitConfig(urls, { token, sshKeyPath })
  const existing = Number(process.env.GIT_CONFIG_COUNT ?? 0)
  const env = gitConfigEnv(entries, existing)
  for (const line of env) {
    const [k, ...v] = line.split("=")
    process.env[k] = v.join("=")
  }
  // later steps (the bump, its retries) reach the submodules the same way
  if (process.env.GITHUB_ENV) appendFileSync(process.env.GITHUB_ENV, env.join("\n") + "\n")

  // actions/checkout sends the job's GITHUB_TOKEN to every github.com URL; scope it to
  // this repository so the submodules' own credential is used for theirs
  const header = await exec(["git", "config", "--local", "--get", "http.https://github.com/.extraheader"]).catch(() => "")
  const repo = process.env.GITHUB_REPOSITORY
  if (header.trim() && repo) {
    await exec(["git", "config", "--local", "--unset-all", "http.https://github.com/.extraheader"])
    await exec(["git", "config", "--local", `http.https://github.com/${repo}/.extraheader`, header.trim()])
    log.info(`scoped the checkout's token to github.com/${repo}`)
  }

  await exec(["git", "submodule", "sync", "--recursive"])
  await exec(["git", "submodule", "update", "--init", "--recursive"], { timeoutMs: 10 * 60_000 })
  log.info(`checked out ${urls.length} submodule(s) with the ${token ? "token" : "deploy key"}`)
}

log.groupEnd()
