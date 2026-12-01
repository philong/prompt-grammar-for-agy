// Settings, paths, and ignore/skip lists for prompt-grammar (ported from claude-grammar v1.7.0).
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

import type { GrammarFix } from './types'

export type Dialect = 'any' | 'us' | 'uk'
export const DISPLAY_MODES = ['reply', 'auto', 'async', 'system', 'statusline', 'user_markdown'] as const
export type DisplayMode = (typeof DISPLAY_MODES)[number]
export type EffectiveDisplayMode = Exclude<DisplayMode, 'auto'>

/** Normalize a display mode setting or alias (e.g. `status-line`, `status_line`, `status line` -> `statusline`). */
export const normalizeDisplay = (value: unknown): DisplayMode | undefined => {
  if (typeof value !== 'string') {
    return undefined
  }
  const norm = value.trim().toLowerCase().replace(/[\s-]+/g, '_')
  if (norm === 'statusline' || norm === 'status_line') {
    return 'statusline'
  }
  return DISPLAY_MODES.includes(norm as DisplayMode) ? (norm as DisplayMode) : undefined
}

export const DEFAULT_MODEL = 'gemini-4-hydrogen-low'
export const DEFAULT_REVIEW_MODEL = 'gemini-4-hydrogen-medium'
export const DEFAULT_AGY_MIN_INTERVAL_MS = 5000
export const MIN_AGY_INTERVAL_MS = 1000
export const MAX_AGY_INTERVAL_MS = 300_000

export type Settings = {
  enabled: boolean
  natural: boolean
  /** Any model ID from `agy models` (e.g., gemini-4-hydrogen-low, gemini-4-carbon-low, claude-sonnet-5-5-low). */
  model: string
  /** Stronger model for /grammar review and /grammar ask; falls back to `model` when unavailable. */
  reviewModel: string
  language: string
  dialect: Dialect
  minWords: number
  maxChars: number
  showWhy: boolean
  history: boolean
  clean: boolean
  askMemory: boolean
  /** How prompt fixes are shown: 'reply' (default: agent appends fixes), 'auto' ('statusline' in CLI when installed, 'reply' in IDE/Desktop), 'async', 'system', 'statusline', or 'user_markdown'. */
  display: DisplayMode
  /** Max time (ms) a live prompt check waits before skipping without blocking the prompt. */
  timeoutMs: number
  /** Allow invoking unmodified `agy -p` when `endpoint` is unset (defaults to true; set false or PROMPT_GRAMMAR_ALLOW_AGY_CLI=0 to require an external endpoint). */
  allowAgyCli: boolean
  /** Minimum interval (ms) between `agy -p` calls across processes. */
  agyMinIntervalMs: number
  /** Optional OpenAI-compatible API URL (llama.cpp, Ollama, LM Studio, OpenRouter). Overrides `agy -p`. */
  endpoint: string
  endpointModel: string
  endpointKey: string
}

export const AUTO = 'auto'
export const ENGLISH = 'English'

/** A language's name as kept and compared: trimmed, each word capitalized ("brazilian portuguese" -> "Brazilian Portuguese"). */
export const languageOf = (x: unknown): string | undefined => {
  const w = typeof x === 'string' ? x.trim().replace(/\s+/g, ' ') : ''
  if (w === '' || w.length > 40) {
    return undefined
  }
  if (w.toLowerCase() === AUTO) {
    return AUTO
  }
  return w
    .split(' ')
    .map(p => p.charAt(0).toUpperCase() + p.slice(1).toLowerCase())
    .join(' ')
}

/** The `language` setting as kept: one name, several joined by ", ", or 'auto'. */
export const languageSetting = (x: unknown): string | undefined => {
  const names = (typeof x === 'string' ? x.split(',') : []).map(languageOf).filter((n): n is string => n !== undefined)
  if (names.includes(AUTO)) {
    return AUTO
  }
  const unique = [...new Set(names)]
  return unique.length === 0 ? undefined : unique.join(', ')
}

/** The languages a setting names, in its order: [] for auto. */
export const languagesOf = (setting: string) => (setting === AUTO ? [] : setting.split(', '))

/** Names in a sentence: "French", "English or French", "English, French or German". */
export const joinNames = (names: readonly string[], and = 'or') =>
  names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} ${and} ${names[names.length - 1]}`

/**
 * The language a check is kept under: the reply's in auto, the one set when there is one, and in a list the listed one the
 * reply names (a whole-word match, so "American English" is English), undefined when it names none of them.
 */
export const keptLanguage = (setting: string, said: string): string | undefined => {
  const names = languagesOf(setting)
  if (names.length === 0) {
    return said
  }
  if (names.length === 1) {
    return setting
  }
  const words = ` ${said.toLowerCase()} `
  return (
    names.find(n => n.toLowerCase() === said.toLowerCase()) ??
    [...names].sort((a, b) => b.length - a.length).find(n => words.includes(` ${n.toLowerCase()} `))
  )
}

/** Two letters in any script: something to check. */
export const LETTERS = /\p{L}{2}/u

/** What a prompt needs to be worth a check: two Latin letters for English alone, two letters of any script otherwise. */
export const lettersFor = (setting: string) => (setting === ENGLISH ? /[A-Za-z]{2}/ : LETTERS)

const pick = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T =>
  allowed.includes(value as T) ? (value as T) : fallback

const parseBoolEnv = (raw: string | undefined): boolean | undefined => {
  const v = (raw ?? '').trim().toLowerCase()
  if (v === '1' || v === 'true' || v === 'on' || v === 'yes') return true
  if (v === '0' || v === 'false' || v === 'off' || v === 'no') return false
  return undefined
}

const clamp = (value: unknown, min: number, max: number, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback

/** Build typed Settings from a raw JSON config object, falling back to defaults. */
export const settingsFrom = (o: Record<string, unknown> = {}, env: Record<string, string | undefined> = process.env): Settings => ({
  enabled: o.enabled !== false,
  natural: o.natural !== false,
  model: typeof o.model === 'string' && o.model.trim() !== '' ? o.model.trim() : DEFAULT_MODEL,
  reviewModel: typeof o.review_model === 'string' && o.review_model.trim() !== '' ? o.review_model.trim() : DEFAULT_REVIEW_MODEL,
  language: languageSetting(o.language) ?? ENGLISH,
  dialect: pick(o.dialect, ['any', 'us', 'uk'] as const, 'any'),
  minWords: clamp(o.min_words, 1, 50, 2),
  maxChars: clamp(o.max_chars, 200, 20000, 6000),
  showWhy: o.show_why !== false,
  history: o.history !== false,
  clean: o.clean !== false,
  askMemory: o.ask_memory !== false,
  display: normalizeDisplay(o.display) ?? 'reply',
  timeoutMs: clamp(o.timeout_ms, 2000, 120000, 120000),
  allowAgyCli:
    typeof o.allow_agy_cli === 'boolean'
      ? o.allow_agy_cli
      : (parseBoolEnv(env.PROMPT_GRAMMAR_ALLOW_AGY_CLI) ?? true),
  agyMinIntervalMs: clamp(o.agy_min_interval_ms, MIN_AGY_INTERVAL_MS, MAX_AGY_INTERVAL_MS, DEFAULT_AGY_MIN_INTERVAL_MS),
  endpoint: typeof o.endpoint === 'string' ? o.endpoint.trim() : '',
  endpointModel: typeof o.endpoint_model === 'string' ? o.endpoint_model.trim() : '',
  endpointKey:
    typeof o.endpoint_key === 'string' && o.endpoint_key.trim() !== ''
      ? o.endpoint_key.trim()
      : (env.PROMPT_GRAMMAR_ENDPOINT_KEY ?? '').trim(),
})

/** Ignore/skip lists plus per-project history flag from a grammar.json file. */
export type Lists = { ignore: string[]; skip: string[]; history: boolean }

export const EMPTY: Lists = { ignore: [], skip: [], history: true }
const CAP = 200

const strings = (x: unknown): string[] =>
  Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string' && s.trim() !== '').map(s => s.trim()) : []

/** A grammar.json's lists. Throws when the text is not a JSON object. */
export const parseLists = (text: string): Lists => {
  const raw = JSON.parse(text) as unknown
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('not a JSON object')
  }
  const o = raw as Record<string, unknown>
  return { ignore: strings(o.ignore), skip: strings(o.skip), history: o.history !== false }
}

/** Lists from several files, joined without repeats, each capped. */
export const mergeLists = (...all: Lists[]): Lists => ({
  ignore: [...new Set(all.flatMap(l => l.ignore))].slice(0, CAP),
  skip: [...new Set(all.flatMap(l => l.skip))].slice(0, CAP),
  history: all.every(l => l.history),
})

const SLASHED = /^\/(.+)\/([a-z]*)$/

const regexOf = (entry: string, defaultFlags = ''): RegExp | null | undefined => {
  const m = SLASHED.exec(entry)
  if (m === null) {
    return null
  }
  const [, source = '', flags = ''] = m
  try {
    return new RegExp(source, (flags || defaultFlags).replace(/[gy]/g, ''))
  } catch {
    return undefined
  }
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const wordRegex = (word: string) => new RegExp(`(^|[^\\p{L}\\p{N}_])${escape(word)}($|[^\\p{L}\\p{N}_])`, 'iu')

export type Ignore = { words: string[]; matchers: RegExp[] }

export const compileIgnore = (entries: readonly string[]): Ignore => {
  const words: string[] = []
  const matchers: RegExp[] = []
  for (const entry of entries) {
    const re = regexOf(entry, 'i')
    if (re === null) {
      words.push(entry)
      matchers.push(wordRegex(entry))
    } else if (re !== undefined) {
      matchers.push(re)
    }
  }
  return { words, matchers }
}

export const isIgnored = (ignore: Ignore, s: string) => ignore.matchers.some(re => re.test(s))

export const compileSkip = (entries: readonly string[]): RegExp[] =>
  entries.flatMap(entry => {
    const re = regexOf(entry)
    if (re !== null) {
      return re === undefined ? [] : [re]
    }
    try {
      return [new RegExp(entry, 'i')]
    } catch {
      return []
    }
  })

const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]+/gu

export const wordCount = (text: string) => {
  const unspaced = (text.match(UNSPACED) ?? []).reduce((n, run) => n + Math.ceil([...run].length / 2), 0)
  return unspaced + (text.replace(UNSPACED, ' ').match(/\p{L}+(['’]\p{L}+)*/gu) ?? []).length
}

export const cut = (text: string, max: number) => {
  if (text.length <= max) {
    return text
  }
  const head = text.slice(0, max)
  const space = head.search(/\s\S*$/)
  return space > max / 2 ? head.slice(0, space) : head
}

export const applyFixes = (text: string, fixes: readonly GrammarFix[]) =>
  fixes.reduce((t, f) => {
    const i = t.toLowerCase().indexOf(f.from.toLowerCase())
    return i < 0 ? t : t.slice(0, i) + f.to + t.slice(i + f.from.length)
  }, text)

export const entriesFrom = (args: string) =>
  (args.includes(',') ? args.split(',') : args.split(/\s+/)).map(s => s.trim()).filter(s => s !== '')

// --- Filesystem paths & persistence ---

export type Paths = {
  globalConfig: string
  projectConfig?: string
  dataDir: string
  historyFile: string
}

const resolveDataDir = (home: string, configDir: string, env: Record<string, string | undefined>): string => {
  if (env.PLUGIN_DATA && env.PLUGIN_DATA.trim() !== '') {
    return env.PLUGIN_DATA.trim().replace(/[\\/]+$/, '')
  }
  if (env.PROMPT_GRAMMAR_DATA_DIR && env.PROMPT_GRAMMAR_DATA_DIR.trim() !== '') {
    return env.PROMPT_GRAMMAR_DATA_DIR.trim().replace(/[\\/]+$/, '')
  }
  if (!env.PROMPT_GRAMMAR_CONFIG_DIR || env.PROMPT_GRAMMAR_CONFIG_DIR.trim() === '') {
    const candidates = [
      join(home, '.gemini', 'antigravity-cli', 'plugin_data', 'prompt-grammar'),
      join(home, '.gemini', 'antigravity', 'plugin_data', 'prompt-grammar'),
      join(home, '.gemini', 'antigravity-ide', 'plugin_data', 'prompt-grammar'),
    ]
    const found = candidates.find(p => existsSync(p))
    if (found !== undefined) {
      return found
    }
  }
  return join(configDir, 'grammar-data')
}

/** Resolve global config (`~/.gemini/config/grammar.json`), project config (`.agents/grammar.json`), and `$PLUGIN_DATA`. */
export const resolvePaths = (cwd?: string, env: Record<string, string | undefined> = process.env): Paths => {
  const home = (env.HOME ?? env.USERPROFILE ?? homedir()).replace(/[\\/]+$/, '')
  const rawConfigDir = env.PROMPT_GRAMMAR_CONFIG_DIR?.trim()
  const configDir = (rawConfigDir ? rawConfigDir : join(home, '.gemini', 'config')).replace(/[\\/]+$/, '')
  const dataDir = resolveDataDir(home, configDir, env)
  let projectConfig: string | undefined
  if (cwd && cwd.trim() !== '') {
    const root = cwd.replace(/[\\/]+$/, '')
    const candidates = [join(root, '.agents', 'grammar.json'), join(root, '.agent', 'grammar.json')]
    projectConfig = candidates.find(p => existsSync(p)) ?? candidates[0]
  }
  return {
    globalConfig: join(configDir, 'grammar.json'),
    projectConfig,
    dataDir,
    historyFile: join(dataDir, 'grammar-history.json'),
  }
}

export const readRawConfig = (path: string): { raw: Record<string, unknown>; error?: string } => {
  if (!existsSync(path)) {
    return { raw: {} }
  }
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { raw: {}, error: 'not a JSON object' }
    }
    return { raw: parsed as Record<string, unknown> }
  } catch (err) {
    return { raw: {}, error: err instanceof Error ? err.message : String(err) }
  }
}

export const loadConfigAndLists = (
  paths: Paths,
  env: Record<string, string | undefined> = process.env,
): { settings: Settings; lists: Lists; projectAllowsHistory: boolean; warnings: string[] } => {
  const warnings: string[] = []
  const g = readRawConfig(paths.globalConfig)
  if (g.error !== undefined) {
    warnings.push(`${paths.globalConfig} is ignored: ${g.error}`)
  }
  const globalLists: Lists = g.error === undefined ? parseLists(JSON.stringify(g.raw)) : EMPTY

  let projectRaw: Record<string, unknown> = {}
  let projectLists: Lists = EMPTY
  if (paths.projectConfig && paths.projectConfig !== paths.globalConfig && existsSync(paths.projectConfig)) {
    const p = readRawConfig(paths.projectConfig)
    if (p.error !== undefined) {
      warnings.push(`${paths.projectConfig} is ignored: ${p.error}`)
    } else {
      projectRaw = p.raw
      projectLists = parseLists(JSON.stringify(p.raw))
    }
  }

  // Project settings can override global settings except endpoint/auth and agy -p allow/throttle for safety.
  const mergedRaw: Record<string, unknown> = { ...g.raw, ...projectRaw }
  for (const key of ['endpoint', 'endpoint_model', 'endpoint_key', 'allow_agy_cli', 'agy_min_interval_ms']) {
    if (g.raw[key] !== undefined) {
      mergedRaw[key] = g.raw[key]
    } else {
      delete mergedRaw[key]
    }
  }
  const settings = settingsFrom(mergedRaw, env)
  const lists = mergeLists(globalLists, projectLists)
  return { settings, lists, projectAllowsHistory: projectLists.history, warnings }
}

/** Atomically update a key in the global grammar.json, preserving all other fields. */
export const writeGlobalField = (globalConfigPath: string, key: string, value: unknown): { ok: true } | { ok: false; error: string } => {
  const existing = readRawConfig(globalConfigPath)
  if (existing.error !== undefined) {
    return { ok: false, error: `${globalConfigPath} does not parse (${existing.error}), so it was left as it is. Fix it by hand.` }
  }
  const next = { ...existing.raw, [key]: value }
  if (value === undefined) {
    delete next[key]
  }
  mkdirSync(dirname(globalConfigPath), { recursive: true })
  const tmp = `${globalConfigPath}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  try {
    chmodSync(tmp, 0o600)
  } catch {
    // Best-effort permission tightening on POSIX.
  }
  renameSync(tmp, globalConfigPath)
  return { ok: true }
}

export const CONFIG_KEYS = [
  'enabled',
  'natural',
  'model',
  'review_model',
  'language',
  'dialect',
  'min_words',
  'max_chars',
  'show_why',
  'history',
  'clean',
  'ask_memory',
  'display',
  'timeout_ms',
  'allow_agy_cli',
  'agy_min_interval_ms',
  'endpoint',
  'endpoint_model',
  'endpoint_key',
] as const
