import type { ActionKind, LegalAction, TeachingAdvice } from './types'

export function resolveTeachingAction(advice: TeachingAdvice | null | undefined, legal: LegalAction[]): { type: ActionKind; amount?: number } | null {
  if (advice?.status !== 'ready') return null
  const action = legal.find(item => item.type === advice.primary_action)
  if (!action) return null
  if (action.type === 'raise') {
    const amount = advice.raise_to
    if (amount == null || !Number.isSafeInteger(amount) || action.min == null || action.max == null
      || !Number.isSafeInteger(action.min) || !Number.isSafeInteger(action.max) || action.min <= 0
      || amount < action.min || amount > action.max) return null
    return { type: 'raise', amount }
  }
  if (action.type === 'call') {
    const amount = action.amount
    if (amount == null || !Number.isSafeInteger(amount) || amount <= 0
      || advice.call_amount !== amount) return null
    return { type: 'call', amount }
  }
  return { type: action.type }
}
