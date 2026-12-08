import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, ApiTimeoutError, DEFAULT_TIMEOUT_MS, createApi, timeoutFromEnv } from './api'
import {
  currentTableRevision, currentTableVersion, rememberTableRevision, resetTableRevision,
} from './tableVersion'
import type { TableView } from './types'

function ok(body: unknown): Response {
  return {
    ok: true, status: 200,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response
}

function failure(status: number, detail: unknown): Response {
  return {
    ok: false, status,
    json: async () => ({ detail }),
    text: async () => JSON.stringify({ detail }),
  } as unknown as Response
}

/** A fetch that rejects when its signal aborts (as a real fetch would). */
function hangingFetch() {
  return vi.fn((_url: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
  })) as unknown as typeof fetch
}

beforeEach(() => { resetTableRevision() })
afterEach(() => { vi.useRealTimers() })

describe('timeout configuration', () => {
  it('accepts a build-time override and rejects invalid values', () => {
    expect(timeoutFromEnv('8000')).toBe(8000)
    expect(timeoutFromEnv(undefined)).toBe(DEFAULT_TIMEOUT_MS)
    expect(timeoutFromEnv('0')).toBe(DEFAULT_TIMEOUT_MS)
    expect(timeoutFromEnv('abc')).toBe(DEFAULT_TIMEOUT_MS)
    expect(timeoutFromEnv('99999999')).toBe(DEFAULT_TIMEOUT_MS)
  })
})

describe('request timeout covers the whole exchange', () => {
  it('aborts a write when response headers never arrive and never retries', async () => {
    vi.useFakeTimers()
    const fetchImpl = hangingFetch()
    const api = createApi({ fetchImpl, timeoutMs: 50 })
    const pending = api.action('fold')
    const assertion = expect(pending).rejects.toBeInstanceOf(ApiTimeoutError)
    await vi.advanceTimersByTimeAsync(50)
    await assertion
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('aborts while the response JSON body is still being read', async () => {
    vi.useFakeTimers()
    const fetchImpl = vi.fn((_url: RequestInfo | URL, init?: RequestInit) => Promise.resolve({
      ok: true, status: 200,
      json: () => new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
      }),
      text: async () => '',
    } as unknown as Response)) as unknown as typeof fetch
    const api = createApi({ fetchImpl, timeoutMs: 30 })
    const pending = api.table()
    const assertion = expect(pending).rejects.toBeInstanceOf(ApiTimeoutError)
    await vi.advanceTimersByTimeAsync(30)
    await assertion
    expect(vi.getTimerCount()).toBe(0)
  })

  it('aborts while an error body is being read', async () => {
    vi.useFakeTimers()
    const fetchImpl = vi.fn((_url: RequestInfo | URL, init?: RequestInit) => Promise.resolve({
      ok: false, status: 503,
      text: () => new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
      }),
    } as unknown as Response)) as unknown as typeof fetch
    const api = createApi({ fetchImpl, timeoutMs: 25 })
    const pending = api.health()
    const assertion = expect(pending).rejects.toBeInstanceOf(ApiTimeoutError)
    await vi.advanceTimersByTimeAsync(25)
    await assertion
  })

  it('clears the timer only after a successful JSON body is read', async () => {
    vi.useFakeTimers()
    const fetchImpl = vi.fn(async () => ok({ hand_id: 'hand-1', table_version: 7 })) as unknown as typeof fetch
    const api = createApi({ fetchImpl, timeoutMs: 50 })
    const view = await api.table()
    expect(view.hand_id).toBe('hand-1')
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(200)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('propagates an external cancellation without calling it a timeout', async () => {
    vi.useFakeTimers()
    const controller = new AbortController()
    const fetchImpl = hangingFetch()
    const api = createApi({ fetchImpl, timeoutMs: 5000 })
    const pending = api.raw('/api/table', { signal: controller.signal })
    const assertion = expect(pending).rejects.toBeInstanceOf(Error)
    controller.abort(new Error('caller cancelled'))
    await assertion
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })
})

describe('restart-safe snapshot revision and error classification', () => {
  const instance = '0123456789abcdef0123456789abcdef'

  it('remembers the full revision from a GET and sends it on writes only', async () => {
    const calls: RequestInit[] = []
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      calls.push(init ?? {})
      return ok({ hand_id: 'hand-2', table_version: 9, table_revision: `${instance}:9` })
    }) as unknown as typeof fetch
    const api = createApi({ fetchImpl })
    expect(currentTableRevision()).toBeUndefined()
    await api.table()
    expect(currentTableRevision()).toBe(`${instance}:9`)
    expect(currentTableVersion()).toBe(9)
    await api.settings({ teaching_mode: true })
    expect((calls[0].headers as Record<string, string>)['X-Table-Revision']).toBeUndefined()
    expect((calls[1].headers as Record<string, string>)['X-Table-Revision']).toBe(`${instance}:9`)
    expect((calls[1].headers as Record<string, string>)['X-Table-Version']).toBeUndefined()
    expect(calls[1].signal).toBeInstanceOf(AbortSignal)
  })

  it('updates the remembered revision from a successful write response', async () => {
    const fetchImpl = vi.fn(async () => ok({
      hand_id: 'hand-3', table_version: 12, table_revision: `${instance}:12`,
    })) as unknown as typeof fetch
    const api = createApi({ fetchImpl })
    await api.action('check')
    expect(currentTableRevision()).toBe(`${instance}:12`)
    expect(currentTableVersion()).toBe(12)
  })

  it('never downgrades to a numeric-only credential after a restart', () => {
    rememberTableRevision({ table_revision: `${instance}:4` } as TableView)
    rememberTableRevision({ table_revision: `${instance}:7` } as TableView)
    expect(currentTableRevision()).toBe(`${instance}:7`)
    rememberTableRevision({ table_revision: 'not-a-revision' } as TableView)
    expect(currentTableRevision()).toBe(`${instance}:7`) // malformed revisions must be ignored
  })

  it('surfaces a restarted-instance 409 as a typed error for the recovery UI', async () => {
    const fetchImpl = vi.fn(async () => failure(409, {
      code: 'stale_table', reason: 'restarted', current: 0, message: 'restarted',
    })) as unknown as typeof fetch
    const api = createApi({ fetchImpl })
    await expect(api.action('fold')).rejects.toMatchObject({
      status: 409, code: 'stale_table',
    })
    expect(fetchImpl).toHaveBeenCalledTimes(1) // no automatic resend
  })

  it('keeps plain HTTP errors as ApiError without inventing a code', async () => {
    const fetchImpl = vi.fn(async () => failure(500, 'boom')) as unknown as typeof fetch
    const api = createApi({ fetchImpl })
    await expect(api.health()).rejects.toBeInstanceOf(ApiError)
  })

  it('ignores malformed revision values instead of corrupting the remembered state', () => {
    rememberTableRevision({ table_revision: NaN } as unknown as TableView)
    expect(currentTableRevision()).toBeUndefined()
    rememberTableRevision({ table_revision: `${instance}:4` } as TableView)
    expect(currentTableRevision()).toBe(`${instance}:4`)
  })
})
