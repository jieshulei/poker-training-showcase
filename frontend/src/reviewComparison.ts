import type { Action } from './types'

export type CompareAction = 'fold' | 'check' | 'call' | 'bet' | 'raise'

interface Opponent {
  seat: string
  name: string
  position: string
  stack: number
}

export interface ComparisonScene {
  pot: number
  stack: number
  put_in: number
  opponents: Opponent[]
  actions: Action[]
  legal_actions: CompareAction[]
}

export interface ComparisonCase {
  id: string
  group: 'practice' | 'new'
  street: string
  position: string
  cards: string[]
  board: string[]
  a: ComparisonScene
  b: ComparisonScene
}

export interface ComparisonChoice {
  action: CompareAction
  reason: string
}

export interface ComparisonFacts {
  style: string
  call: number
  after_call: number
  odds_pct: number | null
  behind: Pick<Opponent, 'name' | 'position'>[]
  effective: Opponent[]
}

export interface ComparisonResult {
  choices: { a: ComparisonChoice; b: ComparisonChoice }
  a: ComparisonFacts
  b: ComparisonFacts
  same_conditions: Record<string, boolean>
}

export type RiverChoice = { action: 'fold' | 'call'; reason: string }

export interface RiverCase {
  cards: string[]
  board: string[]
  position: string
  stack: number
  pot: number
  call: number
  before_bet: number
  behind: string[]
  opponents: { position: string; stack: number; bet: number }[]
  actions: Action[]
}

export interface RiverFacts {
  direct_pot: number
  direct_pct: number
  projected_pots: { amount: number; eligible: string[] }[]
  coach: { line: string; wider: string; narrower: string; check: string }
}

export interface RiverFeedback {
  a: RiverFacts
  b: RiverFacts
  choices: { a: RiverChoice; b: RiverChoice }
  next_case: RiverCase
}
