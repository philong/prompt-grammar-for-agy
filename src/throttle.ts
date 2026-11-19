// Cross-process single-flight lock and minimum-interval cooldown for `agy -p` calls.
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync, writeSync } from 'node:fs'
import { join } from 'node:path'

export type AgySlotOptions = {
  dataDir: string
  minIntervalMs: number
  mode: 'skip' | 'wait'
  lockTtlMs?: number
  maxWaitMs?: number
  clock?: () => number
  sleep?: (ms: number) => Promise<void>
}

export type AgySlotResult =
  | { acquired: true; release: () => void }
  | { acquired: false; reason: string; retryAfterMs?: number }

const DEFAULT_LOCK_TTL_MS = 35_000
const POLL_INTERVAL_MS = 150
const defaultSleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

type LockPayload = { pid?: unknown; startedAt?: unknown; expiresAt?: unknown }

const lockFile = (dataDir: string) => join(dataDir, 'agy-cli.lock')
const throttleFile = (dataDir: string) => join(dataDir, 'agy-throttle.json')

const writeLock = (lockPath: string, now: number, lockTtlMs: number): boolean => {
  const fd = openSync(lockPath, 'wx')
  try {
    const payload = JSON.stringify({ pid: process.pid, startedAt: now, expiresAt: now + lockTtlMs })
    writeSync(fd, payload, null, 'utf8')
  } finally {
    closeSync(fd)
  }
  return true
}

const isLockStale = (lockPath: string, now: number): 'missing' | 'stale' | 'active' => {
  let raw: string
  try {
    raw = readFileSync(lockPath, 'utf8')
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'missing' : 'active'
  }
  try {
    const parsed = JSON.parse(raw) as LockPayload | null
    if (parsed === null || typeof parsed !== 'object' || typeof parsed.expiresAt !== 'number' || !Number.isFinite(parsed.expiresAt)) {
      return 'stale'
    }
    return parsed.expiresAt <= now ? 'stale' : 'active'
  } catch {
    return 'stale'
  }
}

const tryAcquireLock = (lockPath: string, now: number, lockTtlMs: number): boolean => {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return writeLock(lockPath, now, lockTtlMs)
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'EEXIST') {
        throw err
      }
      const status = isLockStale(lockPath, now)
      if (status === 'missing') {
        continue
      }
      if (status === 'stale') {
        try {
          unlinkSync(lockPath)
        } catch {
          // Another process may have replaced or removed it; retry once.
        }
        continue
      }
      return false
    }
  }
  return false
}

const readLastStartedAt = (path: string): number | undefined => {
  if (!existsSync(path)) {
    return undefined
  }
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as { lastStartedAt?: unknown } | null
    return typeof parsed?.lastStartedAt === 'number' && Number.isFinite(parsed.lastStartedAt) ? parsed.lastStartedAt : undefined
  } catch {
    return undefined
  }
}

const writeLastStartedAt = (path: string, lastStartedAt: number) => {
  const tmp = `${path}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`
  writeFileSync(tmp, JSON.stringify({ lastStartedAt }), 'utf8')
  renameSync(tmp, path)
}

/** Acquire exclusive `agy -p` execution slot and enforce minimum interval cooldown across processes. */
export const acquireAgySlot = async (opts: AgySlotOptions): Promise<AgySlotResult> => {
  const clock = opts.clock ?? Date.now
  const sleep = opts.sleep ?? defaultSleep
  const lockTtlMs = opts.lockTtlMs ?? DEFAULT_LOCK_TTL_MS
  const maxWaitMs = opts.maxWaitMs ?? opts.minIntervalMs + 15_000
  const lockPath = lockFile(opts.dataDir)
  const statePath = throttleFile(opts.dataDir)

  mkdirSync(opts.dataDir, { recursive: true })
  const deadline = clock() + Math.max(0, maxWaitMs)

  while (!tryAcquireLock(lockPath, clock(), lockTtlMs)) {
    if (opts.mode === 'skip') {
      return { acquired: false, reason: 'agy -p already running (concurrent call skipped)' }
    }
    const remaining = deadline - clock()
    if (remaining <= 0) {
      return { acquired: false, reason: 'agy -p busy (timed out waiting for active call)' }
    }
    await sleep(Math.min(POLL_INTERVAL_MS, remaining))
  }

  let released = false
  const release = () => {
    if (released) {
      return
    }
    released = true
    try {
      unlinkSync(lockPath)
    } catch {
      // Ignore ENOENT if already removed.
    }
  }

  try {
    const now = clock()
    const lastStartedAt = readLastStartedAt(statePath)
    const waitMs = lastStartedAt === undefined ? 0 : Math.max(0, lastStartedAt + opts.minIntervalMs - now)
    if (waitMs > 0) {
      if (opts.mode === 'skip') {
        release()
        return {
          acquired: false,
          reason: `agy -p throttled (cooldown ${Math.ceil(waitMs / 1000)} s)`,
          retryAfterMs: waitMs,
        }
      }
      if (now + waitMs > deadline) {
        release()
        return {
          acquired: false,
          reason: 'agy -p throttled (cooldown exceeds timeout)',
          retryAfterMs: waitMs,
        }
      }
      await sleep(waitMs)
    }

    writeLastStartedAt(statePath, clock())
    return { acquired: true, release }
  } catch (err) {
    release()
    throw err
  }
}
