import type { Action, ActionKind, Seat, TableView } from './types'

/** Integer chips -> bb text. The engine runs at 1bb = 100 chips. */
export const chip = (amount: number) =>
  `${(amount / 100).toLocaleString('zh-CN', { maximumFractionDigits: 2 })} bb`

/** Decimal bb input -> exact integer chips; reject sub-chip precision. */
export function parseBbInput(value: string): number | null {
  const text = value.trim()
  if (!/^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(text)) return null
  const [whole, fraction = ''] = text.split('.')
  const chips = Number(whole || '0') * 100 + Number(fraction.padEnd(2, '0'))
  return Number.isSafeInteger(chips) ? chips : null
}

/** Signed integer chips, for session/result ledgers. */
export const signedChip = (amount: number) =>
  `${amount > 0 ? '+' : amount < 0 ? '−' : ''}${chip(Math.abs(amount))}`

export const bb = (chips: number) => chips / 100

export function actionText({ action, amount }: Action) {
  if (!amount || action === '弃牌' || action === '过牌') return action
  const verb = action === '跟注' || action === '加注' ? `${action}至` : action
  return `${verb} ${chip(amount)}`
}

export const isAggressive = (action: Action) => action.action === '加注' || action.action === '下注'

export const label: Record<ActionKind, string> = {
  fold: '弃牌',
  check: '过牌',
  call: '跟注',
  raise: '加注',
}

export const streetClass = (street: string) =>
  street.includes('前') ? 'preflop' : street.includes('翻') ? 'flop' : street.includes('转') ? 'turn' : 'river'

export const splitSeatName = (name: string) => {
  const [short, ...rest] = name.split(' · ')
  return { short, role: rest.join(' · ') }
}

export const positionNames: Record<string, string> = {
  BTN: '按钮位', SB: '小盲位', BB: '大盲位', UTG: '枪口位',
  'UTG+1': '早位', 'UTG+2': '早位', LJ: '中位', HJ: '后位', CO: '按钮前一位',
}

export function facingWager(table: TableView) {
  if (!table.legal_actions.some(move => move.type === 'call' && (move.amount ?? 0) > 0)) return
  const action = table.actions
    .filter(move => (move.street ?? table.street) === table.street && isAggressive(move))
    .at(-1)
  if (!action) return
  const seat = table.seats.find(item => action.seat_id
    ? item.id === action.seat_id
    : splitSeatName(item.name).short === splitSeatName(action.actor).short)
  if (seat && !seat.isHero && seat.id !== table.hero_id) return { action, seat }
}

export const seatIsWinner = (seat: Seat, winners: string[] = []) =>
  winners.some(winner => seat.name === winner || seat.name.startsWith(`${winner} ·`))

export const handNumber = (handId?: string) => {
  const value = Number(handId?.replace(/\D/g, ''))
  return Number.isFinite(value) && value > 0 ? value : null
}
