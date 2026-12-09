import type { ActionKind, HandResult, TableView } from '../types'

export const trialPlay = import.meta.env.VITE_TRIAL_PLAY === '1'

interface Choice { kind: ActionKind; amount: number | null; next: number }
interface TrialNode { view: TableView; choices: Choice[] }
interface RevealData {
  cards: Record<string, string[]>
  showdown: Record<number, HandResult>
}

function embedded<T>(id: string): T {
  const source = document.getElementById(id)?.textContent
  if (!source) throw new Error('单手试玩数据缺失。')
  return JSON.parse(source) as T
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function publicResult(result: HandResult, visible: Set<string>): HandResult {
  return {
    ...result,
    hands: result.hands?.filter(hand => visible.has(hand.seat_id)),
    kicker: result.hands?.every(hand => visible.has(hand.seat_id)) ? result.kicker : undefined,
    side_pots: result.side_pots?.map(pot => ({
      ...pot,
      awards: pot.awards?.map(({ hand, ...award }) => visible.has(award.seat_id) ? { ...award, hand } : award),
    })),
  }
}

function openTrial() {
  const recording = embedded<TrialNode[]>('poker-trial-recording')
  const instance = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')
  let position = 0
  let version = 0
  let handNumber = 1
  let revealData: RevealData | undefined
  let showAll = false
  const revealed = new Set<string>()
  let queue = Promise.resolve()
  const revision = () => `${instance}:${version}`

  function read() {
    const { view, choices } = recording[position]
    const allowed = new Map(choices.map(item => [item.kind, item]))
    const legalActions = view.legal_actions.filter(action => allowed.has(action.type)).map(action => {
      if (action.type !== 'raise') return action
      const amount = allowed.get('raise')!.amount!
      return { ...action, min: amount, max: amount, all_in: false }
    })
    const showdown = revealed.size ? revealData?.showdown[position] : undefined
    return json({
      ...view,
      hand_id: `hand-${handNumber}`,
      table_version: version,
      table_revision: revision(),
      review_cards_revealed: showAll,
      legal_actions: legalActions,
      seats: view.seats.map(seat => revealed.has(seat.id) ? { ...seat, cards: revealData?.cards[seat.id] } : seat),
      result: showdown ? publicResult(showdown, new Set([...revealed, view.hero_id ?? 'hero'])) : view.result,
      review: view.review && {
        ...view.review,
        decisions: view.review.decisions.map(({ decision_ms, ...decision }) => decision),
      },
    } satisfies TableView)
  }

  async function refresh(path: string, method: string, headers: Headers, body: string, signal?: AbortSignal | null) {
    if (signal?.aborted) throw signal.reason
    if (method === 'GET' && path === '/api/table') return read()
    if (method !== 'POST' || !['/api/table/action', '/api/table/new', '/api/review/reveal'].includes(path)) {
      return json({ detail: '单手试玩仅提供本手动作、结算和复盘。' }, 404)
    }
    const requested = headers.get('X-Table-Revision')
    if (requested !== revision()) {
      return json({ detail: { code: 'stale_table', reason: requested ? 'stale' : 'revision_required' } }, 409)
    }
    let payload: { action?: ActionKind; amount?: number | null; seat_id?: string }
    try {
      payload = JSON.parse(body || 'null') ?? {}
    } catch {
      return json({ detail: '无法读取这次行动。' }, 422)
    }
    if (path === '/api/table/action') {
      const choice = recording[position].choices.find(edge => edge.kind === payload.action && edge.amount === (payload.amount ?? null))
      if (!choice) return json({ detail: '本手当前没有这个动作或尺度。' }, 422)
      position = choice.next
    } else if (path === '/api/table/new') {
      position = 0
      handNumber++
      showAll = false
      revealed.clear()
    } else {
      if (!recording[position].view.terminal) return json({ detail: '只可在结算后亮牌。' }, 409)
      if (payload.seat_id !== undefined && typeof payload.seat_id !== 'string') {
        return json({ detail: '请选择一个座位。' }, 422)
      }
      if (!revealData) {
        const response = await fetch(new URL('./trial-reveals.json', location.href), { signal })
        if (!response.ok) return json({ detail: '暂时读不到这手的亮牌资料。' }, 503)
        revealData = await response.json() as RevealData
      }
      if (signal?.aborted) throw signal.reason
      if (payload.seat_id === undefined) {
        showAll = true
        Object.keys(revealData.cards).forEach(seat => revealed.add(seat))
      } else if (Object.hasOwn(revealData.cards, payload.seat_id)) {
        revealed.add(payload.seat_id)
      } else {
        return json({ detail: '该座位没有可看的底牌。' }, 409)
      }
    }
    version++
    return read()
  }

  return (...args: Parameters<typeof refresh>) => {
    const response = queue.then(() => refresh(...args))
    queue = response.then(() => undefined, () => undefined)
    return response
  }
}

let trial: ReturnType<typeof openTrial> | undefined

export const trialFetch: typeof fetch = async (input, init) => {
  if (init?.signal?.aborted) throw init.signal.reason
  const request = input instanceof Request ? input : undefined
  const target = new URL(request?.url ?? String(input), location.href)
  if (target.origin !== location.origin) throw new TypeError('Invalid trial request')
  const method = (init?.method ?? request?.method ?? 'GET').toUpperCase()
  const body = typeof init?.body === 'string' ? init.body : (request ? await request.text() : '')
  const headers = new Headers(init?.headers ?? request?.headers)
  trial ??= openTrial()
  return trial(target.pathname, method, headers, body, init?.signal ?? request?.signal)
}
