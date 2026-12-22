// dokploy reads a compose env with dotenv, so an entry follows dotenv's grammar: a quoted
// value may span lines, and an unclosed quote makes an ordinary one-line value
const KEY = String.raw`[\w.-]+`
const QUOTED = String.raw`\s*'(?:\\'|[^'])*'|\s*"(?:\\"|[^"])*"|\s*\`(?:\\\`|[^\`])*\``
// groups: the key, the value, and the value again when it was not read as a quoted one
const ENTRY = new RegExp(
  String.raw`[^\S\r\n]*(?:export\s+)?(${KEY})(?:\s*=\s*?|:\s+?)(${QUOTED}|([^#\r\n]+))?[^\S\r\n]*(?:#[^\r\n]*)?(?![^\r\n])`,
  "dy"
)
const KEY_NAME = new RegExp(`^${KEY}$`)
const BARE_COLON = new RegExp(String.raw`^(?:export\s+)?${KEY}:$`)
const LINE_END = /\r\n?|\n|$/g
// a quote at the start of a value with no unescaped partner after it
const UNCLOSED_QUOTE = /^(['"`])(?:\\\1|(?!\1)[\s\S])*$/

interface EnvBlock {
  key?: string
  value: string
  // where an unquoted value starts
  unquotedAt?: number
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
    blocks.push({
      key: match?.[1],
      value: match?.[2]?.trim() ?? "",
      unquotedAt: match?.indices?.[3]?.[0],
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

const lineAt = (env: string, index: number) => env.slice(0, index).split("\n").length

// what dotenv reads: for each key the value as written, and the line its winning entry starts on
function readEnv(env: string): Map<string, { value: string; line: number }> {
  const normalised = env.replace(/\r\n?/g, "\n")
  const read = new Map<string, { value: string; line: number }>()
  for (const { key, value, start } of envBlocks(normalised)) {
    if (key) read.set(key, { value, line: lineAt(normalised, start) })
  }
  return read
}

// an edit can move where a quote closes, so the result is read again; messages hold no part of the env
function assertReads(result: string, expected: Map<string, { value: string; at: string }>): void {
  const read = readEnv(result)
  const cause = "the env would not read back as intended, most likely because of an unclosed quote"
  for (const [key, { value, at }] of expected) {
    if (read.get(key)?.value !== value) throw new Error(`${at}: ${cause}`)
  }
  for (const [key, { line }] of read) {
    if (!expected.has(key)) throw new Error(`resulting env line ${line}: ${cause}`)
  }
}

function expectedFrom(env: string, source: string): Map<string, { value: string; at: string }> {
  return new Map([...readEnv(env)].map(([key, { value, line }]) => [key, { value, at: `${source} line ${line}` }]))
}

// throws on an update line dotenv would skip, and on an unclosed quote that cuts a value.
// an unquoted "#" still starts a comment, as dotenv reads it
function assertReadable(updates: string): void {
  for (const { key, value, unquotedAt, start, text } of envBlocks(updates)) {
    const at = `env update line ${lineAt(updates, start)}`
    if (!key) {
      const rest = text.trim()
      if (rest && !rest.startsWith("#")) throw new Error(`${at}: not a KEY=VALUE assignment that dotenv reads`)
    } else if (unquotedAt !== undefined && UNCLOSED_QUOTE.test(value) && updates.slice(unquotedAt).trim() !== value) {
      throw new Error(`${at}: a quote is not closed, so dotenv would read a truncated value`)
    }
  }
}

// what dokploy leaves for compose to expand, from its prepareEnvironmentVariablesForFile
const COMPOSE_REFERENCE = /\$\{[A-Za-z_][A-Za-z0-9_]*(?::?[-+?][^{}]*)?\}/

// a KEY=VALUE entry whose value dokploy's dotenv and compose escaping carry byte for byte,
// for mergeEnv; throws on one they would change, naming the key and never the value
export function quoteEnvEntry(key: string, value: string): string {
  if (!KEY_NAME.test(key)) throw new Error("env key to quote is not a name dotenv reads")
  const refuse = (reason: string) => new Error(`env value of ${key} ${reason}`)
  if (value.includes("${{")) throw refuse("holds ${{, which dokploy would resolve")
  if (COMPOSE_REFERENCE.test(value)) throw refuse("holds ${NAME}, which compose would expand")
  if (/[\r\0]/.test(value)) throw refuse("holds a carriage return or a NUL byte")
  // dokploy v0.31.13 refuses to deploy an env with any line starting with its encryption prefix
  // (v0.30.8 does not look); the first line of an entry starts with the key
  if (value.split("\n").slice(1).some((line) => line.trim().startsWith("enc:v1:"))) {
    throw refuse("has a line starting with enc:v1:, which dokploy would take for an encrypted value")
  }

  // a backslash before the closing quote can make dotenv read on into later lines, so such a
  // value goes unquoted, where dotenv trims it, cuts it at "#" and reads a leading quote
  if (value.endsWith("\\")) {
    if (value === value.trim() && !/^['"`]|[#\n]/.test(value)) return `${key}=${value}`
  } else {
    // between double quotes dotenv turns a written \n or \r into the character
    const quote = ["'", "`", '"'].find((q) => !value.includes(q) && !(q === '"' && /\\[nr]/.test(value)))
    if (quote) return `${key}=${quote}${value}${quote}`
  }
  throw refuse("cannot be quoted so that dotenv reads it unchanged")
}

// each key's value as dotenv 16.4.5, dokploy's reader, gives it: comment and quotes gone.
// dokploy's ${{...}} references stay as written
export function readEnvValues(env: string): Map<string, string> {
  return new Map([...readEnv(env)].map(([key, { value }]) => {
    const unquoted = value.replace(/^(['"`])([\s\S]*)\1$/gm, "$2")
    return [key, value.startsWith('"') ? unquoted.replace(/\\n/g, "\n").replace(/\\r/g, "\r") : unquoted]
  }))
}

// the compose env also holds secrets set by hand in dokploy, so only the keys in
// `updates` are touched and everything else is kept; CRLF line endings become LF
export function mergeEnv(existing: string, updates: string): string {
  assertReadable(updates.replace(/\r\n/g, "\n"))
  const pending = parseEnvLines(updates)
  const env = existing.replace(/\r\n/g, "\n")

  const replaced = new Set<string>()
  const lines = envBlocks(env).map(({ key, text }) => {
    if (!key || !pending.has(key)) return text.replace(/\n$/, "")
    replaced.add(key)
    return pending.get(key)!
  })

  for (const [key, entry] of pending) {
    if (!replaced.has(key)) lines.push(entry)
  }

  const merged = lines.join("\n") + (env.endsWith("\n") ? "\n" : "")
  assertReads(merged, new Map([...expectedFrom(env, "current env"), ...expectedFrom(updates, "env update")]))
  return merged
}

// removes the entries of `keys` and keeps every other byte, line endings included
export function dropEnvKeys(existing: string, keys: string[]): string {
  keys.forEach((key, i) => {
    // the argument is not printed: a mistaken one could hold a value
    if (!KEY_NAME.test(key)) throw new Error(`env key #${i + 1} to drop is not a name dotenv reads`)
  })
  const dropped = new Set(keys)
  const result = envBlocks(existing)
    .filter(({ key }) => !key || !dropped.has(key))
    .map(({ text }) => text)
    .join("")
  const expected = expectedFrom(existing, "current env")
  for (const key of dropped) expected.delete(key)
  assertReads(result, expected)
  return result
}
