// Pure Antigravity transcript parsing and batching helpers for scripts/import-history.ts.
import { typedPart } from './check'
import type { Settings } from './config'

export const ENDPOINT_IMPORT_PARALLEL = 3
export const MIN_AGY_IMPORT_DELAY_MS = 2000
export const DEFAULT_AGY_IMPORT_DELAY_MS = 5000

export type ImportPolicy =
  | { ok: true; usesAgyCli: false; parallel: number; delayMs: number }
  | { ok: true; usesAgyCli: true; parallel: 1; delayMs: number; warning: string }
  | { ok: false; error: string }

/** Resolve concurrency, interval, and opt-in policy for transcript backfill. */
export const resolveImportPolicy = (
  settings: Pick<Settings, 'endpoint' | 'agyMinIntervalMs'>,
  opts: { dryRun: boolean; allowAgyCliFlag: boolean; delayMs?: number },
): ImportPolicy => {
  if (settings.endpoint !== '') {
    return {
      ok: true,
      usesAgyCli: false,
      parallel: ENDPOINT_IMPORT_PARALLEL,
      delayMs: Math.max(0, opts.delayMs ?? 0),
    }
  }
  if (!opts.dryRun && !opts.allowAgyCliFlag) {
    return {
      ok: false,
      error:
        'Refusing bulk agy -p import without --allow-agy-cli (bulk headless agy -p calls are unsupported on Antigravity consumer plans). Configure an OpenAI-compatible endpoint (/grammar config endpoint <url>) or pass --allow-agy-cli for Pay-As-You-Go/Enterprise accounts.',
    }
  }
  const baseDelay = Math.max(settings.agyMinIntervalMs, DEFAULT_AGY_IMPORT_DELAY_MS)
  const delayMs = opts.delayMs !== undefined ? Math.max(MIN_AGY_IMPORT_DELAY_MS, opts.delayMs) : baseDelay
  return {
    ok: true,
    usesAgyCli: true,
    parallel: 1,
    delayMs,
    warning: `Warning: running serial throttled agy -p backfill (1 worker, ${delayMs} ms interval). Unsupported on consumer plans; verify transcripts do not mix Enterprise and personal accounts.`,
  }
}

export const BATCH_PROMPTS = 20
export const BATCH_CHARS = 8000

export type TranscriptPrompt = { id: number; text: string; at: number; key: string }

const INTERNAL_MARKERS = [
  'Follow the instructions below strictly. Do not call any tools',
  '<INSTRUCTIONS>\nYou proofread ',
  'Answer with JSON only, no prose and no code fence:',
]

/** Extract one user-typed prompt from an Antigravity transcript.jsonl line, or undefined for everything else. */
export const typedAgyText = (line: string, conversationId = ''): Omit<TranscriptPrompt, 'id'> | undefined => {
  if (!line.includes('"USER_INPUT"') || !line.includes('"USER_EXPLICIT"')) {
    return undefined
  }
  let e: Record<string, unknown>
  try {
    e = JSON.parse(line) as Record<string, unknown>
  } catch {
    return undefined
  }
  if (e.type !== 'USER_INPUT' || e.source !== 'USER_EXPLICIT' || typeof e.content !== 'string' || typeof e.created_at !== 'string') {
    return undefined
  }
  const at = Date.parse(e.created_at)
  if (!Number.isFinite(at)) {
    return undefined
  }
  const text = typedPart(e.content)
  if (text === '' || INTERNAL_MARKERS.some(m => text.includes(m))) {
    return undefined
  }
  const stepIndex = typeof e.step_index === 'number' ? e.step_index : 0
  return { text, at, key: `${conversationId}:${stepIndex}:${at}` }
}

/** Group prompts into model batches capped by prompt count and character budget. */
export const batches = <P extends { text: string }>(prompts: readonly P[]) => {
  const out: P[][] = []
  let cur: P[] = []
  let chars = 0
  for (const p of prompts) {
    if (cur.length > 0 && (cur.length >= BATCH_PROMPTS || chars + p.text.length > BATCH_CHARS)) {
      out.push(cur)
      cur = []
      chars = 0
    }
    cur.push(p)
    chars += p.text.length
  }
  return cur.length > 0 ? [...out, cur] : out
}
