import { describe, expect, it } from 'vitest'
import { playbackCue, snapshotCue } from './tableCues'
import { playbackView, startPlayback } from './tablePlayback'
import type { Action, TableView } from './types'

const before: TableView = {
  hand_id: 'hand-1', street: '翻牌', pot: 2000, hero_id: 'hero',
  community_cards: ['A♥', '9♣', '2♦'], actions: [],
  seats: [
    { id: 'hero', name: '你', stack: 6000, bet: 0, isHero: true },
    { id: 'bot-1', name: 'Bot 1', stack: 4000, bet: 0 },
  ],
  legal_actions: [{ type: 'check' }], current_actor: 'hero',
}

const check: Action = {
  actor: 'Bot 1', seat_id: 'bot-1', street: '翻牌', action: '过牌',
  amount: 0, stack_after: 4000, pot_after: 2000,
  before: { pot: 2000, call: 0, stack: 4000, aggression: 0, facing_all_in: false },
}
const call: Action = {
  ...check, action: '跟注', amount: 4000, stack_after: 0, pot_after: 10000, all_in: true,
  before: { pot: 6000, call: 4000, stack: 4000, aggression: 2, facing_all_in: true },
}

describe('standard action pacing', () => {
  it('shows each opponent action in order without a thinking pause or a future action', () => {
    const actions: Action[] = [
      { ...check, actor: '你', seat_id: 'hero' },
      check,
      { ...check, actor: 'Bot 2', seat_id: 'bot-2', action: '下注', amount: 300, stack_after: 3700, pot_after: 2300 },
      { ...check, actor: 'Bot 3', seat_id: 'bot-3', action: '加注', amount: 700, stack_after: 3300, pot_after: 3000 },
      { ...check, actor: 'Bot 4', seat_id: 'bot-4', action: '跟注', amount: 700, stack_after: 3300, pot_after: 3700 },
      { ...check, actor: 'Bot 5', seat_id: 'bot-5', action: '弃牌', pot_after: 3700 },
    ]
    const after = { ...before, actions }
    const playback = startPlayback(before, after)!
    expect(playback.steps.map(step => [step.kind, 'index' in step ? step.index : undefined])).toEqual([
      ['action', 1], ['action', 2], ['action', 3], ['action', 4], ['action', 5],
    ])
    expect(playback.steps.every(step => step.duration >= 200 && step.duration <= 320)).toBe(true)
    const frame = playbackView({ ...playback, cursor: 1 }, after)
    expect(frame.thinking).toBeUndefined()
    expect(frame.table.actions).toEqual(actions.slice(0, 3))
    expect(frame.focus).toBe(actions[2])
  })

  it('falls back to the complete snapshot when action balances are unavailable', () => {
    const after = { ...before, actions: [{ ...check, stack_after: undefined }] }
    expect(startPlayback(before, after)).toBeNull()
  })
})

describe('simulated thinking', () => {
  it('scales by visible pressure and keeps the wait independent of the actual choice', () => {
    const baseAfter = { ...before, actions: [check] }
    const heavy = { ...baseAfter, community_cards: ['A♥', '3♥', '2♥'], actions: [call] }
    const simpleWait = startPlayback(before, baseAfter, 'thinking')?.steps[0]
    const hardWait = startPlayback(before, heavy, 'thinking')?.steps[0]
    const sameSpotFold = {
      ...heavy,
      actions: [{ ...call, action: '弃牌', amount: 0, stack_after: 4000, pot_after: 6000, all_in: false }],
    }

    expect(simpleWait?.kind).toBe('think')
    expect(hardWait?.kind).toBe('think')
    expect(hardWait!.duration).toBeGreaterThan(simpleWait!.duration + 500)
    expect(startPlayback(before, sameSpotFold, 'thinking')?.steps[0]).toEqual(hardWait)
    expect(startPlayback(before, baseAfter, 'fast')).toBeNull()
  })

  it.each([true, false])('keeps the confirmed prefix before the decision and runout (action context: %s)', hasContext => {
    const shove: Action = {
      ...call, actor: '你', seat_id: 'hero', action: '下注', amount: 4000, stack_after: 0, pot_after: 6000,
      before: hasContext ? { pot: 2000, call: 0, stack: 4000, aggression: 0, facing_all_in: false } : undefined,
    }
    const after: TableView = {
      ...before, street: '河牌', community_cards: [...before.community_cards, '4♥', '9♦'],
      actions: [shove, { ...call, before: hasContext ? call.before : undefined }], terminal: true,
      seats: [before.seats[0], { ...before.seats[1], cards: ['K♣', 'J♠'] }],
      result: { reason: 'showdown', winners: ['你'], pot: 10000, hero_net: 6000 },
    }
    const playback = startPlayback(before, after, 'thinking')
    expect(playback?.steps.slice(0, 3).map(step => step.kind)).toEqual(['action', 'think', 'action'])
    expect(playback!.steps[1].duration).toBeGreaterThan(800)
    const frame = playbackView({ ...playback!, cursor: 1 }, after)
    expect(frame.thinking).toEqual({ seatId: 'bot-1', actor: 'Bot 1' })
    expect(frame.focus).toBeUndefined()
    expect(frame.table.actions).toEqual([shove])
    expect(frame.table.pot).toBe(6000)
    expect(frame.table.seats[1].stack).toBe(4000)
    expect(frame.table.seats[1].cards).toBeUndefined()
    expect(frame.table.community_cards).toEqual(before.community_cards)
    expect(frame.table.legal_actions).toEqual([])
    expect(frame.table.result).toBeNull()
  })
})

describe('table audio timing', () => {
  it('leaves thinking quiet and plays the all-in and award on their own frames', () => {
    const after: TableView = {
      ...before, street: '河牌', community_cards: [...before.community_cards, '4♥', '9♦'],
      actions: [call], terminal: true,
      result: { reason: 'showdown', winners: ['你'], pot: 10000, hero_net: 6000 },
    }
    const playback = startPlayback(before, after, 'thinking')!
    const sounds = playback.steps.map((_, cursor) => playbackCue({ ...playback, cursor }, after))
    expect(sounds).toEqual([undefined, 'shove', 'deal', 'deal', undefined, 'award'])
    expect(snapshotCue(before, after, playback)).toBeUndefined()
  })

  it('plays the next board only when the cards become visible', () => {
    const after: TableView = {
      ...before, street: '转牌', community_cards: [...before.community_cards, '4♥'],
      actions: [{ ...check, street: '转牌' }],
    }
    const playback = startPlayback(before, after, 'thinking')!
    expect(snapshotCue(before, after)).toBe('deal')
    expect(playbackCue(playback, after)).toBe('deal')
    const following = { ...playback, cursor: 1 }
    expect(playbackCue(following, after)).toBe('check')
    expect(snapshotCue(before, after, following)).toBeUndefined()
  })
})
