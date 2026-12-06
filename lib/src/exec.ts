import { spawn } from "node:child_process"

export type ExecOptions = {
  cwd?: string;
  env?: Record<string, string | undefined>;
  /** kills the whole process group after this many ms; 0 or undefined waits forever */
  timeoutMs?: number;
}

// credentials in URLs (https://user:secret@host, x-access-token:…@) and bare GitHub tokens
export function redact(text: string): string {
  return text
    .replace(/(\/\/)[^/\s:@]+:[^/\s@]+@/g, "$1***@")
    .replace(/\b(gh[pousr]_|github_pat_)[A-Za-z0-9_]+/g, "$1***")
}

function describe(argv: string[]): string {
  return redact(argv.map((a) => (/[\s'"]/.test(a) ? JSON.stringify(a) : a)).join(" "))
}

// runs argv directly, never through a shell, so tag and scope names stay plain arguments.
// the child leads its own process group: a timeout kills it and everything it started.
export function exec(argv: string[], opts: ExecOptions = {}): Promise<string> {
  if (!Array.isArray(argv) || argv.length === 0) throw new TypeError("exec: argv must be a non-empty array")

  return new Promise((resolve, reject) => {
    const child = spawn(argv[0], argv.slice(1), {
      cwd: opts.cwd,
      env: opts.env ? { ...process.env, ...opts.env } : process.env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: true
    })

    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    child.stdout.on("data", (b: Buffer) => stdout.push(b))
    child.stderr.on("data", (b: Buffer) => stderr.push(b))

    let timedOut = false
    const timer = opts.timeoutMs
      ? setTimeout(() => {
        timedOut = true
        try {
          process.kill(-child.pid!, "SIGKILL")
        } catch {
          child.kill("SIGKILL")
        }
      }, opts.timeoutMs)
      : undefined

    child.on("error", (err) => {
      clearTimeout(timer)
      reject(new Error(`${describe(argv)}: ${redact(err.message)}`))
    })

    child.on("close", (code, signal) => {
      clearTimeout(timer)
      if (timedOut) {
        reject(new Error(`command timed out after ${opts.timeoutMs}ms: ${describe(argv)}`))
      } else if (code !== 0) {
        const detail = redact(Buffer.concat(stderr).toString("utf-8").trim())
        reject(new Error(`command failed (${code ?? signal}): ${describe(argv)}${detail ? `\n${detail}` : ""}`))
      } else {
        resolve(Buffer.concat(stdout).toString("utf-8"))
      }
    })
  })
}

export function execWithTimeout(argv: string[], timeoutMs: number = 30_000, opts: Omit<ExecOptions, "timeoutMs"> = {}): Promise<string> {
  return exec(argv, { ...opts, timeoutMs })
}
