import { describe, expect, test } from "bun:test"
import { gitConfigEnv, githubRepoOf, submoduleGitConfig } from "../src/git/submodule-credentials"

describe("submodule credentials", () => {
  test("reads owner/repo from https and ssh URLs", () => {
    expect(githubRepoOf("https://github.com/justAnArthur/just-kit-swift.git")).toBe("justAnArthur/just-kit-swift")
    expect(githubRepoOf("https://github.com/justAnArthur/just-kit-swift")).toBe("justAnArthur/just-kit-swift")
    expect(githubRepoOf("git@github.com:justAnArthur/just-kit-swift.git")).toBe("justAnArthur/just-kit-swift")
    expect(githubRepoOf("https://gitlab.com/x/y.git")).toBeNull()
  })

  test("a token rewrites each GitHub submodule URL to an authenticated one", () => {
    expect(submoduleGitConfig(["https://github.com/o/mirror.git", "../relative", "git@github.com:o/other.git"], { token: "T" })).toEqual([
      ["url.https://x-access-token:T@github.com/o/mirror.git.insteadOf", "https://github.com/o/mirror.git"],
      ["url.https://x-access-token:T@github.com/o/other.git.insteadOf", "git@github.com:o/other.git"]
    ])
  })

  test("a deploy key rewrites to ssh and sets the key", () => {
    expect(submoduleGitConfig(["https://github.com/o/mirror.git"], { sshKeyPath: "/tmp/k" })).toEqual([
      ["url.git@github.com:o/mirror.git.insteadOf", "https://github.com/o/mirror.git"],
      ["core.sshCommand", "ssh -i /tmp/k -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new"]
    ])
  })

  test("goes to GIT_CONFIG_* after the entries already there", () => {
    expect(gitConfigEnv([["a.b", "1"]], 2)).toEqual(["GIT_CONFIG_COUNT=3", "GIT_CONFIG_KEY_2=a.b", "GIT_CONFIG_VALUE_2=1"])
  })
})
