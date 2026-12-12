import { handNumber, isAggressive } from './format'
import type { Action, BetRefund, TableView } from './types'

const dealStreets = ['翻牌', '转牌', '河牌'] as const
const cardsOnStreet: Record<string, number> = { 翻牌前: 0, 翻牌: 3, 转牌: 4, 河牌: 5 }
export const PACE_STORAGE_KEY = 'poker.actionPace'
export type ActionPace = 'fast' | 'standard' | 'thinking'

export type PlaybackStep =
  | { kind: 'action' | 'think'; index: number; duration: number }
  | { kind: 'refund'; refunds: BetRefund[]; duration: number }
  | { kind: 'deal'; street: typeof dealStreets[number]; duration: number }
  | { kind: 'showdown' | 'award'; duration: number }

export function revealStart(street: typeof dealStreets[number]) {
  return street === '翻牌' ? 0 : cardsOnStreet[street] - 1
}

export interface TablePlayback {
  before: TableView
  steps: PlaybackStep[]
  cursor: number
}

function boardPressure(cards: string[]) {
  const ranks = [...new Set(cards.map(card => '23456789TJQKA'.indexOf(card.slice(0, -1).replace('10', 'T')) + 2))]
    .sort((a, b) => a - b)
  const paired = ranks.length < cards.length
  if (ranks.includes(14)) ranks.unshift(1)
  const connected = ranks.some((rank, index) => index + 2 < ranks.length && ranks[index + 2] - rank <= 4)
  const suits = cards.map(card => card.slice(-1))
  const repeatedSuits = Math.max(0, ...suits.map(suit => suits.filter(value => value === suit).length))
  return (paired ? 80 : 0) + (connected ? 95 : 0) + (repeatedSuits >= 3 ? 150 : repeatedSuits === 2 ? 55 : 0)
}

function newRefunds(before: TableView, after: TableView) {
  return after.refunds?.slice(before.refunds?.length ?? 0) ?? []
}

function prefixBalances(before: TableView, after: TableView, street: string, count: number, includeLastRefund: boolean) {
  const balances = new Map(before.seats.map(seat => [
    seat.id, { ...seat, cards: undefined, isActive: false, bet: street === before.street ? seat.bet : 0 },
  ]))
  const refunds = newRefunds(before, after)
  for (let index = before.actions.length; index < count; index++) {
    const action = after.actions[index]
    const seat = action.seat_id ? balances.get(action.seat_id) : undefined
    if (seat) {
      seat.stack = action.stack_after ?? seat.stack
      if (action.street === street) seat.bet = action.amount ?? seat.bet
      if (action.action === '弃牌') seat.isFolded = true
    }
    if (index + 1 < count || includeLastRefund) {
      for (const refund of refunds.filter(item => item.after_action === index + 1)) {
        const refunded = balances.get(refund.seat_id)
        if (refunded) {
          refunded.stack += refund.amount
          if (refund.street === street) refunded.bet = refund.matched
        }
      }
    }
  }
  return balances
}

function prefixPot(before: TableView, after: TableView, count: number) {
  if (count <= before.actions.length) return before.pot
  const refunded = newRefunds(before, after)
    .filter(refund => refund.after_action === count)
    .reduce((total, refund) => total + refund.amount, 0)
  return (after.actions[count - 1].pot_after ?? before.pot) - refunded
}

/** Recover timing inputs from the public prefix on older running API instances. */
function observedSpot(before: TableView, after: TableView, pending: Action, index: number) {
  const street = pending.street ?? before.street
  const balances = prefixBalances(before, after, street, index, true)
  const seat = balances.get(pending.seat_id ?? '')
  const stack = seat?.stack ?? 0
  const price = Math.max(0, ...[...balances.values()].map(player => player.bet))
  const call = Math.min(stack, Math.max(0, price - (seat?.bet ?? 0)))
  const raises = after.actions.slice(0, index).filter(action => action.street === street && isAggressive(action))
  return {
    pot: prefixPot(before, after, index), call, stack, aggression: raises.length,
    facing_all_in: call > 0 && Boolean(raises.at(-1)?.all_in),
  }
}

function thinkingActions(before: TableView, after: TableView, added: Action[]): PlaybackStep[] {
  const offset = before.actions.length
  const hero = before.hero_id ?? 'hero'
  const hand = handNumber(before.hand_id) ?? 0
  let waitingTime = 0
  return added.flatMap<PlaybackStep>((action, index) => {
    const isOpponent = action.seat_id !== hero
    const emphasized = isAggressive(action) || action.all_in
    if (!isOpponent && !emphasized) return []
    const step: PlaybackStep = {
      kind: 'action', index: offset + index,
      duration: action.all_in ? 420 : emphasized || action.action === '跟注' ? 260 : 145,
    }
    if (!isOpponent) return [step]

    const spot = action.before ?? observedSpot(before, after, action, step.index)
    const board = after.community_cards.slice(0, cardsOnStreet[action.street ?? before.street] ?? 0)
    const price = spot.call / Math.max(1, spot.pot + spot.call)
    const commitment = spot.call / Math.max(1, spot.stack)
    const variation = (hand * 31 + step.index * 47) % 111
    const wait = Math.min(1500, 175 + variation
      + (board.length ? 85 + boardPressure(board) : 0)
      + 460 * price + 410 * commitment + 135 * Math.min(2, Math.max(0, spot.aggression - 1))
      + (spot.facing_all_in ? 230 : 0))
    // Speed up long sequences using only time already spent, independent of later actions.
    const duration = Math.max(100, Math.round(wait * (waitingTime >= 6200 ? 0.35 : 1)))
    waitingTime += duration
    return [{ kind: 'think', index: step.index, duration }, step]
  })
}

function standardActions(before: TableView, added: Action[]): PlaybackStep[] {
  const hero = before.hero_id ?? 'hero'
  const offset = before.actions.length
  let elapsed = 0
  return added.flatMap<PlaybackStep>((action, index) => {
    const emphasized = isAggressive(action) || action.all_in
    if (action.seat_id === hero && !emphasized) return []
    // Compress a long sequence based on what has already played.
    const duration = elapsed >= 1800 ? 200 : emphasized ? 320 : action.action === '跟注' ? 260 : 220
    elapsed += duration
    return [{ kind: 'action', index: offset + index, duration }]
  })
}

export function startPlayback(before: TableView | null, after: TableView, pace: ActionPace = 'standard'): TablePlayback | null {
  if (!before || before.terminal || before.hand_id !== after.hand_id) return null
  const offset = before.actions.length
  const added = after.actions.slice(offset)
  // A view with no action balances (for example an older API instance) is
  // still playable immediately, with the original snapshot rendering.
  if (!added.length || added.some(action => !action.seat_id || action.stack_after == null || action.pot_after == null)) {
    return null
  }
  const previousBet = before.actions.filter(action => action.street === before.street && isAggressive(action)).at(-1)
  const newShove = added.findIndex(action => action.all_in)
  const firstAllIn = previousBet?.all_in ? 0 : newShove
  const significant = added.flatMap((action, index) => (
    isAggressive(action) || action.all_in
    || (firstAllIn >= 0 && index >= firstAllIn && action.action === '跟注')
    || (firstAllIn >= 0 && after.result?.reason === 'fold' && index === added.length - 1)
      ? [index] : []
  ))
  let selected = significant.slice(-2)
  if (firstAllIn >= 0 && significant.length) {
    const anchor = newShove >= 0 ? newShove : significant[0]
    const priority = [significant[0], anchor, ...[...significant].reverse()]
    selected = [...new Set(priority)].slice(0, 3).sort((a, b) => a - b)
  }
  const steps = pace === 'standard' ? standardActions(before, added)
    : pace === 'thinking' ? thinkingActions(before, after, added)
      : selected.map<PlaybackStep>(index => ({
        kind: 'action', index: offset + index, duration: firstAllIn >= 0 ? 420 : 260,
      }))
  const showdown = after.result?.reason === 'showdown' && (selected.length > 0 || after.actions.some(action => action.all_in))
  if (showdown || (after.result?.reason === 'fold' && firstAllIn >= 0)) {
    const refunds = newRefunds(before, after)
      .filter(refund => refund.after_action === after.actions.length)
    if (refunds.length) steps.push({ kind: 'refund', refunds, duration: 380 })
    if (showdown) {
      const closedOn = after.actions.at(-1)?.street ?? after.street
      const shown = Math.max(before.community_cards.length, cardsOnStreet[closedOn] ?? after.community_cards.length)
      for (const street of dealStreets) {
        if (cardsOnStreet[street] > shown && cardsOnStreet[street] <= after.community_cards.length) {
          steps.push({ kind: 'deal', street, duration: street === '河牌' ? 420 : 340 })
        }
      }
      steps.push({ kind: 'showdown', duration: shown < after.community_cards.length ? 520 : 760 })
    }
    steps.push({ kind: 'award', duration: 570 })
  }
  return steps.length ? { before, steps, cursor: 0 } : null
}

export function playbackStreet(playback: TablePlayback, after: TableView, cursor = playback.cursor) {
  const step = playback.steps[cursor]
  if (step.kind === 'deal') return step.street
  if (step.kind === 'action' || step.kind === 'think') {
    return after.actions[step.index]?.street ?? playback.before.street
  }
  if (step.kind === 'refund') return after.actions.at(-1)?.street ?? playback.before.street
  return after.street
}

/** Only for rendering a confirmed action prefix. The complete response owns game state. */
export function playbackView(playback: TablePlayback, after: TableView) {
  const { before, steps, cursor } = playback
  const step = steps[cursor]
  const count = step.kind === 'action' ? step.index + 1 : step.kind === 'think' ? step.index : after.actions.length
  const actions = after.actions.slice(0, count)
  const focus: Action | undefined = step.kind === 'action' ? actions.at(-1) : undefined
  const pending = step.kind === 'think' ? after.actions[step.index] : undefined
  const street = playbackStreet(playback, after)
  const showHands = after.result?.reason === 'showdown'
    && (step.kind === 'award' || (after.review_cards_revealed !== false && (step.kind === 'deal' || step.kind === 'showdown')))
  const balances = prefixBalances(before, after, street, count, step.kind !== 'action')
  const seats = [...balances.values()].map(seat => {
    const settled = after.seats.find(item => item.id === seat.id)
    return {
      ...seat,
      stack: step.kind === 'award' ? (settled?.stack ?? seat.stack) : seat.stack,
      bet: step.kind === 'award' ? 0 : seat.bet,
      cards: showHands && !seat.isFolded ? settled?.cards : undefined,
    }
  })
  const table: TableView = {
    ...before, actions, seats, street, terminal: false, current_actor: pending?.seat_id, players_to_act_after_hero: null,
    pot: pending ? (pending.before?.pot ?? prefixPot(before, after, count))
      : step.kind === 'action' ? (focus?.pot_after ?? before.pot)
      : step.kind === 'refund' ? prefixPot(before, after, count) : (after.result?.pot ?? after.pot),
    community_cards: after.community_cards.slice(0, cardsOnStreet[street] ?? after.community_cards.length),
    result: null, review: null, teaching_advice: null, legal_actions: [],
  }
  const thinking = pending?.seat_id ? { seatId: pending.seat_id, actor: pending.actor } : undefined
  return { table, focus, step, thinking, showHands }
}

// The two player views show a brief seat cue before a completed action.
// Cue time depends only on the number of actions already shown.
export function withSeatCues(playback:TablePlayback | null, after:TableView):TablePlayback | null {
  if (!playback) return null
  const steps:PlaybackStep[] = []
  let count = 0
  for (const step of playback.steps) {
    if (step.kind === 'action' && after.actions[step.index]?.seat_id !== (after.hero_id ?? 'hero')) {
      steps.push({kind:'think',index:step.index,duration:count++ < 3 ? 290 : 170})
    }
    steps.push(step)
  }
  return {...playback,steps}
}

// Rebuild only a verified public preflop prefix for a newly dealt hand.
// Never rewind a resumed game, infer a missing chip amount, or replay the previous hand.
export function openingPlayback(after:TableView, pace:ActionPace) {
  const first = after.actions[0]
  if (pace==='fast' || !first?.before || after.terminal || after.street!=='翻牌前' ||
    after.community_cards.length || after.refunds?.length || after.current_actor!==after.hero_id ||
    after.actions.some(a=>!a.before || a.street!=='翻牌前' || a.seat_id===after.hero_id ||
      !after.seats.some(s=>s.id===a.seat_id))) return null
  const seats = after.seats.map(seat=>{
    const move = after.actions.find(a=>a.seat_id===seat.id)
    const stack = move?.before?.stack ?? seat.stack
    return {...seat,stack,bet:seat.bet-(stack-seat.stack),isActive:false,isFolded:false,cards:undefined}
  })
  if (seats.some(s=>!Number.isSafeInteger(s.bet) || s.bet<0) ||
      seats.reduce((sum,s)=>sum+s.bet,0)!==first.before.pot) return null
  const before:TableView = {...after,seats,actions:[],pot:first.before.pot,
    current_actor:first.seat_id,legal_actions:[],teaching_advice:null,practice:undefined,
    current_price_callers:null,positions_to_act_after_hero:null,players_to_act_after_hero:null}
  const timeline=startPlayback(before,after,pace)
  return pace==='standard' ? withSeatCues(timeline,after) : timeline
}
