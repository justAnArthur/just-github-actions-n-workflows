import { appendFileSync, existsSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { exec } from "@justanarthur/just-github-actions-n-workflows-lib/exec"
import { getEnv, log } from "@justanarthur/just-github-actions-n-workflows-lib/github"
import { gitConfigEnv, submoduleGitConfig, submoduleSshCommand } from "@justanarthur/just-github-actions-n-workflows-lib/git/submodule-credentials"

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
  // the key is scoped to the submodules: `-c` reaches the clone processes, and each submodule's
  // own config keeps it for the later push (the parent's origin stays on checkout's key)
  const keyArgs = sshKeyPath ? ["-c", `core.sshCommand=${submoduleSshCommand(sshKeyPath)}`] : []
  await exec(["git", ...keyArgs, "submodule", "update", "--init", "--recursive"], { timeoutMs: 10 * 60_000 })
  if (sshKeyPath) {
    await exec(["git", "submodule", "foreach", "--recursive", 'git config --local core.sshCommand "$SUBMODULE_SSH_COMMAND"'], {
      env: { SUBMODULE_SSH_COMMAND: submoduleSshCommand(sshKeyPath) }
    })
  }
  log.info(`checked out ${urls.length} submodule(s) with the ${token ? "token" : "deploy key"}`)
}

log.groupEnd()
