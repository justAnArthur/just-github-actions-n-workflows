import { exec } from "../exec"

// a commit with the files it changed (paths relative to the repo root)
export type CommitRecord = {
  sha?: string;
  message: string;
  files: string[];
}

const RS = "\u001e"
const NUL = "\u0000"

function parseLog(stdout: string): CommitRecord[] {
  return stdout
    .split(RS)
    .filter((chunk) => chunk.includes(NUL))
    .map((chunk) => {
      const [sha, message, rest = ""] = chunk.split(NUL)
      const files = rest.split("\n").map((f) => f.trim()).filter(Boolean)
      return { sha: sha.trim(), message, files }
    })
}

// git writes the separators itself: spawn refuses arguments with NUL bytes
const FORMAT = "--format=%x1e%H%x00%B%x00"

// the commits of `range` (e.g. "<sha>..HEAD", or "HEAD" for all history), newest first
export async function readCommitRange(range: string, cwd?: string): Promise<CommitRecord[]> {
  return parseLog(await exec(["git", "log", FORMAT, "--name-only", range, "--"], { cwd }))
}

// the given commits, in the given order
export async function readCommits(shas: string[], cwd?: string): Promise<CommitRecord[]> {
  if (shas.length === 0) return []
  return parseLog(await exec(["git", "log", "--no-walk=unsorted", FORMAT, "--name-only", ...shas, "--"], { cwd }))
}

// the pushed commits of a push event: read from git for their files, or from the event
// itself (added/modified/removed) when git doesn't have them
export async function readPushCommits(event: any, cwd?: string): Promise<CommitRecord[]> {
  const commits: any[] = event?.commits ?? []
  const fromEvent = (c: any): CommitRecord => ({
    sha: c.id,
    message: c.message ?? "",
    files: [...(c.added ?? []), ...(c.modified ?? []), ...(c.removed ?? [])]
  })
  const shas = commits.map((c) => c.id).filter((id) => typeof id === "string" && /^[0-9a-f]{7,40}$/.test(id))
  if (shas.length !== commits.length) return commits.map(fromEvent)
  try {
    const read = await readCommits(shas, cwd)
    if (read.length === commits.length) return read
  } catch {
    // shallow checkout or unknown commits: the event's file lists are the next best
  }
  return commits.map(fromEvent)
}
