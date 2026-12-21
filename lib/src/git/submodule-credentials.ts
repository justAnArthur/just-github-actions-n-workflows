// git config that lets a job reach private GitHub submodules with their own credential
// (a token or a deploy key), without writing it to any config file: the entries go to
// GIT_CONFIG_COUNT / GIT_CONFIG_KEY_n / GIT_CONFIG_VALUE_n, which every later git process
// of the job reads. each submodule URL is rewritten (url.<new>.insteadOf <old>), so
// clone, fetch and push in the submodule all use it.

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
      entries.push([`url.git@github.com:${repo}.git.insteadOf`, url])
    }
  }
  return entries
}

// the ssh command that uses the mirror's deploy key. it is never job-wide: it goes to the
// submodule clone with `git -c` and to each submodule's own config, so the parent's origin
// keeps the key of actions/checkout
export function submoduleSshCommand(sshKeyPath: string): string {
  return `ssh -i ${sshKeyPath} -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new`
}

// the lines to append to $GITHUB_ENV for these entries, after `existing` GIT_CONFIG_* ones
export function gitConfigEnv(entries: [string, string][], existing: number = 0): string[] {
  const lines = entries.flatMap(([key, value], i) => [`GIT_CONFIG_KEY_${existing + i}=${key}`, `GIT_CONFIG_VALUE_${existing + i}=${value}`])
  return [`GIT_CONFIG_COUNT=${existing + entries.length}`, ...lines]
}
