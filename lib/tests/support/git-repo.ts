import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { exec } from "../../src/exec"

// a throwaway git repo with a bare "origin", for tests that commit, tag and push
export async function makeRepo(): Promise<{
  dir: string
  remote: string
  git: (...args: string[]) => Promise<string>
  write: (path: string, content: string) => Promise<void>
  commit: (message: string, files?: Record<string, string>) => Promise<string>
  cleanup: () => Promise<void>
}> {
  const root = await mkdtemp(join(tmpdir(), "justactions-test-"))
  const dir = join(root, "work")
  const remote = join(root, "origin.git")
  await mkdir(dir)
  await exec(["git", "init", "-q", "--bare", remote])
  const git = (...args: string[]) => exec(["git", ...args], {
    cwd: dir,
    env: {
      GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com",
      GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1"
    }
  })
  await git("init", "-q", "-b", "main")
  await git("remote", "add", "origin", remote)
  const write = async (path: string, content: string) => {
    await mkdir(dirname(join(dir, path)), { recursive: true })
    await writeFile(join(dir, path), content)
  }
  const commit = async (message: string, files: Record<string, string> = {}) => {
    for (const [path, content] of Object.entries(files)) await write(path, content)
    await git("add", "-A")
    await git("commit", "-q", "--allow-empty", "-m", message)
    return (await git("rev-parse", "HEAD")).trim()
  }
  return { dir, remote, git, write, commit, cleanup: () => rm(root, { recursive: true, force: true }) }
}
