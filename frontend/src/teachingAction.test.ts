import { describe, expect, it } from 'vitest'
import { resolveTeachingAction } from './teachingAction'
import type { TeachingAdvice } from './types'

const advice: Extract<TeachingAdvice, { status: 'ready' }> = {
  status: 'ready', primary_action: 'raise', raise_to: 900, call_amount: 200,
  action_mix: [], pot_odds_pct: 20, confidence: '中', evidence: [], disclaimer: '模型建议',
}
describe('teaching action legality', () => {
  it.each([NaN, Infinity, 899.5, 500, 4100, null])('does not alter an unusable raise recommendation %s', amount => {
    expect(resolveTeachingAction({ ...advice, raise_to: amount }, [{ type: 'raise', min: 600, max: 4000 }])).toBeNull()
  })
  it('permits an exact short all-in and refuses malformed bounds', () => {
    expect(resolveTeachingAction(advice, [{ type: 'raise', min: 900, max: 900, all_in: true }])).toEqual({ type: 'raise', amount: 900 })
    expect(resolveTeachingAction(advice, [{ type: 'raise', min: NaN, max: 4000 }])).toBeNull()
  })
  it('requires the displayed call price to match the current legal price', () => {
    expect(resolveTeachingAction({ ...advice, primary_action: 'call' }, [{ type: 'call', amount: 200 }])).toEqual({ type: 'call', amount: 200 })
    expect(resolveTeachingAction({ ...advice, primary_action: 'call' }, [{ type: 'call', amount: 500 }])).toBeNull()
    expect(resolveTeachingAction({ ...advice, primary_action: 'call', call_amount: undefined }, [{ type: 'call', amount: 200 }])).toBeNull()
  })
  it('requires ready advice and a currently available legal action', () => {
    expect(resolveTeachingAction(advice, [{ type: 'fold' }])).toBeNull()
    expect(resolveTeachingAction({ status: 'unavailable', message: '', disclaimer: '' }, [{ type: 'fold' }])).toBeNull()
    expect(resolveTeachingAction(null, [{ type: 'fold' }])).toBeNull()
  })
})
