// dokploy reads a compose env with dotenv, so an entry follows dotenv's grammar: a quoted
// value may span lines, and an unclosed quote makes an ordinary one-line value
const KEY = String.raw`[\w.-]+`
const ENTRY = new RegExp(
  String.raw`[^\S\r\n]*(?:export\s+)?(${KEY})(?:\s*=|:(?=\s))(?:\s*'(?:\\'|[^'])*'|\s*"(?:\\"|[^"])*"|\s*\`(?:\\\`|[^\`])*\`|([^#\r\n]*))[^\S\r\n]*(?:#[^\r\n]*)?(?![^\r\n])`,
  "dy"
)
const KEY_NAME = new RegExp(`^${KEY}$`)
const BARE_COLON = new RegExp(String.raw`^(?:export\s+)?${KEY}:$`)
const LINE_END = /\r\n?|\n|$/g
// a quote at the start of a value with no unescaped partner after it
const UNCLOSED_QUOTE = /^(['"`])(?:\\\1|(?!\1)[\s\S])*$/

interface EnvBlock {
  key?: string
  // set when the value was not read as a quoted one
  unquoted?: { value: string; start: number }
  start: number
  text: string
}

// the env cut into entries and other lines, each with its line ending; joined, they are the input
function envBlocks(env: string): EnvBlock[] {
  const blocks: EnvBlock[] = []
  for (let start = 0; start < env.length; ) {
    ENTRY.lastIndex = start
    const match = ENTRY.exec(env)
    LINE_END.lastIndex = match ? ENTRY.lastIndex : start
    LINE_END.exec(env)
    const value = match?.[2]
    blocks.push({
      key: match?.[1],
      unquoted: value === undefined ? undefined : { value: value.trim(), start: match!.indices![2]![0] },
      start,
      text: env.slice(start, LINE_END.lastIndex)
    })
    start = LINE_END.lastIndex
  }
  return blocks
}

export function parseEnvLines(text: string): Map<string, string> {
  const entries = new Map<string, string>()
  for (const { key, text: entry } of envBlocks(text.replace(/\r\n/g, "\n"))) {
    if (!key) continue
    const line = entry.trim()
    // dotenv reads "KEY:" only with whitespace after it, which an empty value loses to trim
    entries.set(key, BARE_COLON.test(line) ? `${line} ` : line)
  }
  return entries
}

// an update that dokploy would not read as written throws; the message never holds a value
function assertReadable(updates: string): void {
  for (const { key, unquoted, start, text } of envBlocks(updates)) {
    const line = updates.slice(0, start).split("\n").length
    if (!key) {
      const rest = text.trim()
      if (rest && !rest.startsWith("#")) throw new Error(`env update line ${line}: not a KEY=VALUE assignment that dotenv reads`)
    } else if (unquoted && UNCLOSED_QUOTE.test(unquoted.value) && updates.slice(unquoted.start).trim() !== unquoted.value) {
      throw new Error(`env update line ${line}: the quote opened for ${key} is not closed, so dotenv would read a truncated value`)
    }
  }
}

// the compose env also holds secrets set by hand in dokploy, so only the keys in
// `updates` are touched and everything else is kept; CRLF line endings become LF
export function mergeEnv(existing: string, updates: string): string {
  assertReadable(updates.replace(/\r\n/g, "\n"))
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
  for (const key of keys) {
    // cut at "=" or a line break, past which a mistaken argument would hold a value
    if (!KEY_NAME.test(key)) throw new Error(`env key "${key.split(/[=\r\n]/)[0]}" is not a name dotenv reads`)
  }
  const dropped = new Set(keys)
  return envBlocks(existing)
    .filter(({ key }) => !key || !dropped.has(key))
    .map(({ text }) => text)
    .join("")
}
