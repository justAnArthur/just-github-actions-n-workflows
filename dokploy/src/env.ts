// dokploy reads a compose env with dotenv, so an entry follows dotenv's grammar: a quoted
// value may span lines, and an unclosed quote makes an ordinary one-line value
const ENTRY = /[^\S\r\n]*(?:export\s+)?([\w.-]+)(?:\s*=|:(?=\s))(?:\s*'(?:\\'|[^'])*'|\s*"(?:\\"|[^"])*"|\s*`(?:\\`|[^`])*`|[^#\r\n]*)[^\S\r\n]*(?:#[^\r\n]*)?(?![^\r\n])/y
const LINE_END = /\r\n?|\n|$/g

interface EnvBlock {
  key?: string
  text: string
}

// the env cut into entries and other lines, each with its line ending; joined, they are the input
function envBlocks(env: string): EnvBlock[] {
  const blocks: EnvBlock[] = []
  for (let start = 0; start < env.length; ) {
    ENTRY.lastIndex = start
    const key = ENTRY.exec(env)?.[1]
    LINE_END.lastIndex = key ? ENTRY.lastIndex : start
    LINE_END.exec(env)
    blocks.push({ key, text: env.slice(start, LINE_END.lastIndex) })
    start = LINE_END.lastIndex
  }
  return blocks
}

export function parseEnvLines(text: string): Map<string, string> {
  const entries = new Map<string, string>()
  for (const { key, text: entry } of envBlocks(text.replace(/\r\n/g, "\n"))) {
    if (key) entries.set(key, entry.trim())
  }
  return entries
}

// the compose env also holds secrets set by hand in dokploy, so only the keys in
// `updates` are touched and everything else is kept; CRLF line endings become LF
export function mergeEnv(existing: string, updates: string): string {
  const pending = parseEnvLines(updates)
  const env = existing.replace(/\r\n/g, "\n")

  const replaced = new Set<string>()
  const merged = envBlocks(env).map(({ key, text }) => {
    if (!key || !pending.has(key)) return text.replace(/\n$/, "")
    replaced.add(key)
    return pending.get(key)!
  })

  for (const [key, entry] of pending) {
    if (!replaced.has(key)) merged.push(entry)
  }

  return merged.join("\n") + (env.endsWith("\n") ? "\n" : "")
}

// removes the entries of `keys` and keeps every other byte, line endings included
export function dropEnvKeys(existing: string, keys: string[]): string {
  const dropped = new Set(keys)
  return envBlocks(existing)
    .filter(({ key }) => !key || !dropped.has(key))
    .map(({ text }) => text)
    .join("")
}
