import { describe, expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { exec, execWithTimeout, redact } from "../src/exec"

describe("exec", () => {
  test("passes arguments as they are, never through a shell", async () => {
    const dir = await mkdtemp(join(tmpdir(), "exec-"))
    const evil = `x'; touch ${join(dir, "pwned")}; echo '`
    expect(await exec(["printf", "%s", evil])).toBe(evil)
    expect(existsSync(join(dir, "pwned"))).toBe(false)
    await rm(dir, { recursive: true })
  })

  test("rejects with the exit code and stderr", async () => {
    await expect(exec(["sh", "-c", "echo boom >&2; exit 3"])).rejects.toThrow(/failed \(3\).*\n.*boom/s)
  })

  test("refuses a command string", () => {
    expect(() => exec("git status" as any)).toThrow(TypeError)
  })

  test("a timeout kills the whole process group", async () => {
    const dir = await mkdtemp(join(tmpdir(), "exec-"))
    const pidFile = join(dir, "pid")
    // the grandchild would outlive a kill of the direct child only
    const script = `sleep 30 & echo $! > ${pidFile}; wait`
    await expect(execWithTimeout(["sh", "-c", script], 300)).rejects.toThrow(/timed out after 300ms/)
    await Bun.sleep(100)
    const pid = Number(readFileSync(pidFile, "utf-8").trim())
    expect(() => process.kill(pid, 0)).toThrow()
    await rm(dir, { recursive: true })
  })

  test("the timeout error does not leak a token in the command", async () => {
    const url = "https://x-access-token:ghs_SECRET123@github.com/o/r"
    const err = await execWithTimeout(["sh", "-c", "sleep 5", url], 100).catch((e) => e)
    expect(String(err.message)).not.toContain("ghs_SECRET123")
    expect(String(err.message)).toContain("https://***@github.com/o/r")
  })
})

describe("redact", () => {
  test("hides URL credentials and bare GitHub tokens", () => {
    expect(redact("git ls-remote https://x-access-token:abc@github.com/o/r")).toBe("git ls-remote https://***@github.com/o/r")
    expect(redact("token ghp_abcDEF123 and github_pat_11AB_cd")).toBe("token ghp_*** and github_pat_***")
  })
})
