import type { Action, TableView } from './types'
import { actionText, positionNames, splitSeatName } from './format'

export function positionLabel(position?:string) {
  return [position, position && positionNames[position]].filter(Boolean).join(' · ')
}

export function actionLabel(table:TableView, action?:Action) {
  if (!action) return ''
  const seat = table.seats.find(s => s.id === action.seat_id)
  const actor = seat?.isHero ? '你' : action.position ?? seat?.position ?? splitSeatName(action.actor).short
  return [actor, actionText(action), action.all_in ? '全下' : ''].filter(Boolean).join(' ')
}

// Use only the visible snapshot. The final response may already contain later streets.
export function turnLabel(table:TableView, focus?:Action, thinking?:string) {
  if (table.terminal) return '本手结束'
  if (focus) return '刚才 · ' + actionLabel(table,focus)
  const seat = table.seats.find(s=>s.id===(thinking ?? table.current_actor))
  if (!seat) return '等待行动'
  if (seat.isHero || seat.id === table.hero_id) return '轮到你行动'
  return '轮到 ' + [seat.position,splitSeatName(seat.name).short].filter(Boolean).join(' ')
}

// Seats proceed clockwise from the player's left. Keep the two nearest seats
// at the ends of the arc even on a six-handed table.
export function arcSeat(index:number, count:number) {
  const slots: Record<number,number[]> = {
    5:[0,1,3.5,6,7], 6:[0,1,3,4,6,7], 7:[0,1,2.4,3.5,4.6,6,7], 8:[0,1,2,3,4,5,6,7],
  }
  const slot = slots[count]?.[index] ?? index
  const edge = Math.min(slot,7-slot)
  return {
    x:slot===0 ? 10 : slot===7 ? 90 : slot===1 ? 10.5 : slot===6 ? 89.5 : 50+(slot-3.5)*18,
    y:edge===0 ? 61 : edge===1 ? 34 : 14+Math.abs(slot-3.5)*2.6,
  }
}
