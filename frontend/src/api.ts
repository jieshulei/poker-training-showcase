import type { ActionKind, StudyUpdate, TableStyle, TableView, TrainingSettings } from './types'
import type { ComparisonCase, ComparisonChoice, ComparisonResult, RiverCase, RiverChoice, RiverFacts, RiverFeedback } from './reviewComparison'
import { currentTableRevision, rememberTableRevision } from './tableVersion'
import { browserFetch, browserPlay } from './browser/transport'
import { trialFetch, trialPlay } from './trial/transport'

const base = import.meta.env.VITE_API_BASE_URL ?? ''
export const DEFAULT_TIMEOUT_MS = 15_000

export class ApiError extends Error {
  constructor(message: string, public readonly status?: number, public readonly code?: string) {
    super(message)
  }
}

export class ApiTimeoutError extends ApiError {
  constructor(public readonly timeoutMs: number) {
    super(`请求超时（${timeoutMs} ms）`, undefined, 'timeout')
  }
}

/** Build-time override: VITE_API_TIMEOUT_MS=8000. Invalid values fall back. */
export function timeoutFromEnv(raw: unknown): number {
  if (raw === undefined || raw === null || raw === '') return DEFAULT_TIMEOUT_MS
  const value = Number(raw)
  return Number.isFinite(value) && value >= 1000 && value <= 600_000
    ? Math.round(value)
    : DEFAULT_TIMEOUT_MS
}

export interface ApiOptions {
  baseUrl?: string
  timeoutMs?: number
  fetchImpl?: typeof fetch
}

function headersToObject(input?: HeadersInit): Record<string, string> {
  const out: Record<string, string> = {}
  if (!input) return out
  if (Array.isArray(input)) {
    for (const [key, value] of input) out[key] = value
  } else if (typeof Headers !== 'undefined' && input instanceof Headers) {
    input.forEach((value, key) => { out[key] = value })
  } else {
    Object.assign(out, input as Record<string, string>)
  }
  return out
}

function revisionHeader(init?: RequestInit): Record<string, string> {
  const method = (init?.method ?? 'GET').toUpperCase()
  if (method === 'GET' || method === 'HEAD') return {}
  const revision = currentTableRevision()
  return revision === undefined ? {} : { 'X-Table-Revision': revision }
}

/**
 * A single timeout covers the *whole* exchange: request body upload, response
 * headers and reading the response JSON. Clearing it as soon as headers arrive
 * would leave a stalled body hanging forever. Failed or timed-out writes are
 * never retried here: the server may already have executed the action.
 */
export function createApi(options: ApiOptions = {}) {
  const fetchImpl = options.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init))
  const timeoutMs = options.timeoutMs ?? timeoutFromEnv(import.meta.env.VITE_API_TIMEOUT_MS)
  const root = options.baseUrl ?? base

  async function request<T>(path: string, init?: RequestInit): Promise<T> {
    const controller = new AbortController()
    const external = init?.signal
    const relay = () => controller.abort(external?.reason)
    if (external) {
      if (external.aborted) controller.abort(external.reason)
      else external.addEventListener('abort', relay, { once: true })
    }
    const timeout = new ApiTimeoutError(timeoutMs)
    const timer = setTimeout(() => controller.abort(timeout), timeoutMs)
    try {
      const headers = {
        'Content-Type': 'application/json',
        ...headersToObject(init?.headers),
        ...revisionHeader(init),
      }
      const response = await fetchImpl(`${root}${path}`, { ...init, headers, signal: controller.signal })
      if (!response.ok) {
        const text = await response.text()
        let code: string | undefined
        try {
          const parsed = JSON.parse(text) as { detail?: unknown }
          const detail = parsed.detail
          code = detail && typeof detail === 'object' ? (detail as { code?: string }).code : undefined
        } catch { /* non-JSON error body: keep the plain status error */ }
        throw new ApiError(`服务器返回 ${response.status}`, response.status, code)
      }
      return await response.json() as Promise<T>
    } catch (error) {
      if (controller.signal.aborted) {
        if (controller.signal.reason instanceof ApiTimeoutError) throw controller.signal.reason
        if (external?.aborted) throw error  // caller cancelled, not a timeout
        throw timeout // fetchImpl ignored the signal but our timer fired
      }
      throw error
    } finally {
      clearTimeout(timer)
      if (external) external.removeEventListener('abort', relay)
    }
  }

  function unwrap(value: unknown): TableView {
    const record = value as Record<string, unknown>
    const view = (record.table ?? record) as TableView
    rememberTableRevision(view)
    return view
  }

  return {
    // Low-level entry for callers that need to pass their own AbortSignal.
    raw: <T>(path: string, init?: RequestInit) => request<T>(path, init),
    health: () => request<{ status?: string }>('/api/health'),
    newTable: async (playerCount?: number, tableStyle?: TableStyle): Promise<TableView> => unwrap(await request<unknown>(
      '/api/table/new',
      {
        method: 'POST',
        ...(playerCount == null && tableStyle == null ? {} : {
          body: JSON.stringify({ player_count: playerCount, table_style: tableStyle }),
        }),
      },
    )),
    table: async (): Promise<TableView> => unwrap(await request<unknown>('/api/table')),
    action: async (type: ActionKind, amount?: number, viaCoach?: boolean): Promise<TableView> => unwrap(await request<unknown>(
      '/api/table/action', { method: 'POST', body: JSON.stringify({ action: type, amount, via_coach: viaCoach }) },
    )),
    settings: async (patch: Partial<TrainingSettings>): Promise<TableView> => unwrap(await request<unknown>(
      '/api/settings', { method: 'POST', body: JSON.stringify(patch) },
    )),
    openCoach: async (kind: 'hint' | 'answer'): Promise<TableView> => unwrap(await request<unknown>(
      '/api/coach/access', { method: 'POST', body: JSON.stringify({ kind }) },
    )),
    revealReview: async (seatId?: string): Promise<TableView> => unwrap(await request<unknown>(
      '/api/review/reveal', { method: 'POST', body: seatId === undefined ? undefined : JSON.stringify({ seat_id: seatId }) },
    )),
    study: async (update: StudyUpdate): Promise<TableView> => unwrap(await request<unknown>(
      '/api/table/study', { method: 'POST', body: JSON.stringify(update) },
    )),
    comparisons: (signal: AbortSignal) => request<ComparisonCase[]>('/api/review/comparisons', { signal }),
    revealComparison: (id: string, a: ComparisonChoice, b: ComparisonChoice, signal: AbortSignal) =>
      request<ComparisonResult>(`/api/review/comparisons/${encodeURIComponent(id)}/reveal`, {
        method: 'POST', body: JSON.stringify({ a, b }), signal,
      }),
    riverPractice: (signal: AbortSignal) => request<{ a: RiverCase; b: RiverCase }>('/api/review/comparisons/river', { signal }),
    riverFeedback: (a: RiverChoice, b: RiverChoice, signal: AbortSignal) =>
      request<RiverFeedback>('/api/review/comparisons/river/feedback', {
        method: 'POST', body: JSON.stringify({ a, b }), signal,
      }),
    riverTransfer: (choice: RiverChoice, signal: AbortSignal) =>
      request<{ facts: RiverFacts; choice: RiverChoice }>('/api/review/comparisons/river/transfer', {
        method: 'POST', body: JSON.stringify(choice), signal,
      }),
    resetSession: async (): Promise<TableView> => unwrap(await request<unknown>('/api/session/reset', { method: 'POST' })),
    rebuy: async (): Promise<TableView> => unwrap(await request<unknown>('/api/table/rebuy', { method: 'POST' })),
  }
}

export type Api = ReturnType<typeof createApi>
export const api: Api = createApi(trialPlay ? { baseUrl: '', fetchImpl: trialFetch }
  : browserPlay ? { baseUrl: '', fetchImpl: browserFetch } : undefined)
