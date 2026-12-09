import { DEFAULT_STYLE } from '../components/TableStylePicker'

export const browserPlay = import.meta.env.VITE_BROWSER_PLAY === '1'
const loadTimeoutMs = 120_000

type Phase = 'download' | 'deal'
type Answer = {
  type: 'response'
  id: number
  status: number
  body: string
  headers: [string, string][]
}
type WorkerMessage = Answer | { type: 'phase'; phase: Phase } |
  { type: 'ready' } | { type: 'error'; id?: number }
type WorkerRequest = {
  path: string
  query: string
  method: string
  body: string
  headers: [string, string][]
}

function createGameWorker() {
  const url = new URL(`${import.meta.env.BASE_URL}runtime/worker.js`, location.href)
  const worker = new Worker(url, { name: 'poker-training' })
  const pending = new Map<number, { resolve: (answer: Answer) => void; reject: (error: unknown) => void }>()
  let nextId = 1
  let stopped = false
  let startReady: () => void
  let startFailed: (error: Error) => void
  const ready = new Promise<void>((resolve, reject) => { startReady = resolve; startFailed = reject })
  const timer = setTimeout(() => stop(new Error('浏览器引擎加载超时。')), loadTimeoutMs)

  function stop(error: Error) {
    if (stopped) return
    stopped = true
    clearTimeout(timer)
    worker.terminate()
    startFailed(error)
    for (const call of pending.values()) call.reject(error)
    if (active?.ready === ready) active = undefined
    reportPhase = undefined
  }

  worker.addEventListener('error', () => stop(new Error('浏览器牌局引擎已停止。')))
  worker.addEventListener('messageerror', () => stop(new Error('无法读取浏览器牌局。')))
  worker.addEventListener('message', ({ data }: MessageEvent<WorkerMessage>) => {
    if (data.type === 'phase') {
      reportPhase?.(data.phase)
    } else if (data.type === 'ready') {
      clearTimeout(timer)
      reportPhase = undefined
      startReady()
    } else if (data.type === 'error') {
      if (data.id == null) stop(new Error('浏览器引擎加载失败。'))
      else pending.get(data.id)?.reject(new Error('无法完成这次牌局操作。'))
    } else if (data.type === 'response') {
      pending.get(data.id)?.resolve(data)
    }
  })
  worker.postMessage({ type: 'init', style: DEFAULT_STYLE })

  function request(message: WorkerRequest, signal?: AbortSignal | null): Promise<Answer> {
    if (stopped) return Promise.reject(new Error('浏览器牌局引擎已停止。'))
    if (signal?.aborted) return Promise.reject(signal.reason)
    const id = nextId++
    return new Promise((resolve, reject) => {
      const finish = () => { signal?.removeEventListener('abort', abort); pending.delete(id) }
      const fail = (error: unknown) => { finish(); reject(error) }
      const abort = () => fail(signal?.reason)
      pending.set(id, { resolve: value => { finish(); resolve(value) }, reject: fail })
      signal?.addEventListener('abort', abort, { once: true })
      try { worker.postMessage({ type: 'request', id, request: message }) }
      catch (error) { fail(error) }
    })
  }

  return { ready, request }
}

let active: ReturnType<typeof createGameWorker> | undefined
let reportPhase: ((phase: Phase) => void) | undefined

async function getGameWorker() {
  const client = active ??= createGameWorker()
  await client.ready
  return client
}

export async function startBrowserGame(onPhase: (phase: Phase) => void) {
  reportPhase = onPhase
  await getGameWorker()
}

export const browserFetch: typeof fetch = async (input, init) => {
  const request = input instanceof Request ? input : undefined
  const url = new URL(request?.url ?? String(input), location.origin)
  const method = (init?.method ?? request?.method ?? 'GET').toUpperCase()
  if (url.origin !== location.origin || !url.pathname.startsWith('/api/') || !['GET', 'POST'].includes(method)) {
    throw new TypeError('Invalid browser API request')
  }
  const client = await getGameWorker()
  const headers = new Headers(init?.headers ?? request?.headers)
  const body = typeof init?.body === 'string' ? init.body : (request ? await request.text() : '')
  const result = await client.request({
    path: url.pathname,
    query: url.search.slice(1),
    method,
    headers: [...headers],
    body,
  }, init?.signal ?? request?.signal)
  return new Response(result.body, { status: result.status, headers: result.headers })
}
