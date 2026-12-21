// git config that lets a job reach private GitHub submodules with their own credential
// (a token or a deploy key), without writing it to any config file: the entries go to
// GIT_CONFIG_COUNT / GIT_CONFIG_KEY_n / GIT_CONFIG_VALUE_n, which every later git process
// of the job reads. each submodule URL is rewritten (url.<new>.insteadOf <old>), so
// clone, fetch and push in the submodule all use it.

// the deploy key lives behind this ssh host alias (see submoduleSshConfig), so it is used for the
// submodule URLs only and never replaces the key the parent's origin pushes with
export const SUBMODULE_SSH_HOST = "github.com-submodule"

export type SubmoduleCredential = { token?: string; sshKeyPath?: string }

// owner/repo of a GitHub remote URL in https or scp-like ssh form
export function githubRepoOf(url: string): string | null {
  const m = url.trim().match(/^(?:https:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([^/]+\/[^/]+?)(?:\.git)?\/?$/)
  return m ? m[1] : null
}

export function submoduleGitConfig(urls: string[], cred: SubmoduleCredential): [string, string][] {
  const entries: [string, string][] = []
  for (const url of urls) {
    const repo = githubRepoOf(url)
    if (!repo) continue
    if (cred.token) {
      entries.push([`url.https://x-access-token:${cred.token}@github.com/${repo}.git.insteadOf`, url])
    } else if (cred.sshKeyPath) {
      entries.push([`url.git@${SUBMODULE_SSH_HOST}:${repo}.git.insteadOf`, url])
    }
  }
  return entries
}

// a block for ~/.ssh/config: ssh reads it next to the -i / -o flags of checkout's core.sshCommand,
// and it only matches the alias, so origin (host github.com) keeps checkout's key
export function submoduleSshConfig(sshKeyPath: string): string {
  return [
    `Host ${SUBMODULE_SSH_HOST}`,
    "  HostName github.com",
    "  HostKeyAlias github.com",
    `  IdentityFile ${sshKeyPath}`,
    "  IdentitiesOnly yes",
    "  StrictHostKeyChecking accept-new",
    ""
  ].join("\n")
}

// the lines to append to $GITHUB_ENV for these entries, after `existing` GIT_CONFIG_* ones
export function gitConfigEnv(entries: [string, string][], existing: number = 0): string[] {
  const lines = entries.flatMap(([key, value], i) => [`GIT_CONFIG_KEY_${existing + i}=${key}`, `GIT_CONFIG_VALUE_${existing + i}=${value}`])
  return [`GIT_CONFIG_COUNT=${existing + entries.length}`, ...lines]
}
