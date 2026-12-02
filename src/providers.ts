// Model completion router: agy -p (any `agy models` ID) or OpenAI-compatible HTTP endpoint.
import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { Settings } from './config'
import { endpointComplete, hostOf } from './endpoint'
import type { EndpointAnswer } from './endpoint'
import { acquireAgySlot } from './throttle'

export type CompletionRequest = {
  model: string
  system: string
  prompt: string
  maxTokens: number
  timeoutMs: number
}

export type Completer = (req: CompletionRequest) => Promise<EndpointAnswer>

export const INTERNAL_ENV = 'PROMPT_GRAMMAR_INTERNAL'

export const AGY_GATE_MESSAGE =
  'agy -p is disabled (allow_agy_cli is false); enable it with /grammar config allow_agy_cli true or configure an OpenAI-compatible endpoint (/grammar config endpoint <url>)'

export type ProviderCallOptions = {
  dataDir?: string
  throttleMode?: 'skip' | 'wait'
  clock?: () => number
  sleep?: (ms: number) => Promise<void>
  allowThinking?: boolean
  fetcher?: typeof fetch
}

/** True when either an external endpoint is configured or `agy -p` fallback is enabled. */
export const isProviderReady = (s: Settings): boolean => s.endpoint !== '' || s.allowAgyCli

const EMPTY_CWD = join(tmpdir(), 'prompt-grammar-empty')

/** Wrap system instructions and user input into a single non-interactive agy -p prompt. */
export const formatAgyPrompt = (systemPrompt: string, userPrompt: string) =>
  `Follow the instructions below strictly. Do not call any tools, do not read files, and do not add commentary.

<INSTRUCTIONS>
${systemPrompt}
</INSTRUCTIONS>

<INPUT>
${userPrompt}
</INPUT>`

/** Run one non-interactive `agy -p` call using the user's Antigravity login and any model from `agy models`. */
export const agyComplete: Completer = ({ model, system, prompt, timeoutMs }) =>
  new Promise(resolve => {
    try {
      mkdirSync(EMPTY_CWD, { recursive: true })
    } catch {
      // Proceed even if tmpdir already exists.
    }
    const env = { ...process.env, [INTERNAL_ENV]: '1' }
    const args = ['--model', model, '--disable-slash-commands', '--output-format', 'json', '-p', formatAgyPrompt(system, prompt)]
    const child = spawn('agy', args, { cwd: EMPTY_CWD, env, stdio: ['ignore', 'pipe', 'pipe'] })

    let stdout = ''
    let stderr = ''
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGTERM')
      setTimeout(() => child.kill('SIGKILL'), 1000).unref()
    }, timeoutMs)

    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', chunk => (stdout += chunk))
    child.stderr.on('data', chunk => (stderr += chunk))

    child.on('error', err => {
      clearTimeout(timer)
      resolve({ isAnswered: false, reason: `agy -p: ${err.message}` })
    })

    child.on('close', code => {
      clearTimeout(timer)
      if (timedOut) {
        resolve({ isAnswered: false, reason: `${model}: no answer in ${Math.round(timeoutMs / 1000)} s` })
        return
      }
      const line = stdout
        .trim()
        .split('\n')
        .reverse()
        .find(l => l.trim().startsWith('{'))
      if (line === undefined) {
        const msg = stderr.trim().slice(0, 160) || `exit ${code ?? 'unknown'}`
        resolve({ isAnswered: false, reason: `${model}: ${msg}` })
        return
      }
      try {
        const parsed = JSON.parse(line) as { status?: string; response?: string; error?: string }
        if (parsed.status !== 'SUCCESS' || typeof parsed.response !== 'string' || parsed.response.trim() === '') {
          resolve({ isAnswered: false, reason: `${model}: ${parsed.error || parsed.status || `exit ${code}`}` })
          return
        }
        resolve({ isAnswered: true, text: parsed.response.trim() })
      } catch (err) {
        resolve({ isAnswered: false, reason: `${model}: bad JSON output (${err instanceof Error ? err.message : String(err)})` })
      }
    })
  })

/** The model name displayed in help, stats, and footers. */
export const modelName = (s: Settings, fallback: string) => (s.endpoint === '' ? fallback : s.endpointModel || 'the default model')

/** Human-readable checker description for /grammar help and /grammar on. */
export const checkerOf = (s: Settings) =>
  s.endpoint !== ''
    ? `${modelName(s, s.model)} at ${hostOf(s.endpoint)}`
    : s.allowAgyCli
      ? s.model
      : 'none (set endpoint or allow_agy_cli true)'

const runAgyCall = async (
  s: Settings,
  req: CompletionRequest,
  completer: Completer,
  opts: ProviderCallOptions = {},
): Promise<EndpointAnswer> => {
  if (!s.allowAgyCli) {
    return { isAnswered: false, gated: true, reason: AGY_GATE_MESSAGE }
  }
  if (!opts.dataDir) {
    return completer(req)
  }
  const slot = await acquireAgySlot({
    dataDir: opts.dataDir,
    minIntervalMs: s.agyMinIntervalMs,
    mode: opts.throttleMode ?? 'skip',
    lockTtlMs: Math.max(req.timeoutMs + 5000, 35_000),
    maxWaitMs: req.timeoutMs,
    clock: opts.clock,
    sleep: opts.sleep,
  })
  if (!slot.acquired) {
    return { isAnswered: false, throttled: true, reason: slot.reason }
  }
  try {
    return await completer(req)
  } finally {
    slot.release()
  }
}

/** Route a prompt check call to either the configured OpenAI-compatible endpoint or gated/throttled `agy -p`. */
export const completeCheck = async (
  s: Settings,
  system: string,
  prompt: string,
  timeoutMs?: number,
  completer: Completer = agyComplete,
  opts?: ProviderCallOptions,
): Promise<EndpointAnswer> => {
  const maxTokens = 2048
  if (s.endpoint !== '') {
    return endpointComplete(
      s.endpoint,
      s.endpointModel,
      s.endpointKey,
      {
        system,
        prompt,
        maxTokens,
        timeoutMs: timeoutMs ?? Math.max(s.timeoutMs, 30000),
      },
      opts?.fetcher,
    )
  }
  return runAgyCall(
    s,
    {
      model: s.model,
      system,
      prompt,
      maxTokens,
      timeoutMs: timeoutMs ?? s.timeoutMs,
    },
    completer,
    { throttleMode: 'skip', ...opts },
  )
}

/** Route /grammar review or /grammar ask to endpoint, else gated/throttled `review_model` falling back to `model`. */
export const completeCoaching = async (
  s: Settings,
  system: string,
  prompt: string,
  maxTokens: number,
  timeoutMs: number,
  completer: Completer = agyComplete,
  opts?: ProviderCallOptions,
): Promise<{ text: string; model: string } | { refused: string }> => {
  if (s.endpoint !== '') {
    const r = await endpointComplete(
      s.endpoint,
      s.endpointModel,
      s.endpointKey,
      {
        system,
        prompt,
        maxTokens,
        timeoutMs,
        allowThinking: opts?.allowThinking,
      },
      opts?.fetcher,
    )
    return r.isAnswered ? { text: r.text.trim(), model: modelName(s, s.reviewModel) } : { refused: r.reason }
  }
  const clock = opts?.clock ?? Date.now
  const deadline = clock() + timeoutMs
  let refused = ''
  for (const model of [...new Set([s.reviewModel, s.model])]) {
    const remaining = deadline - clock()
    if (remaining <= 0) {
      break
    }
    const r = await runAgyCall(
      s,
      { model, system, prompt, maxTokens, timeoutMs: remaining },
      completer,
      { throttleMode: 'wait', ...opts },
    )
    if (r.isAnswered) {
      return { text: r.text.trim(), model }
    }
    refused = r.reason
    if (r.gated || r.throttled) {
      break
    }
  }
  return { refused: refused || 'timed out' }
}
