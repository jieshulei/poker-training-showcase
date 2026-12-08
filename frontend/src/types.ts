export type ActionKind = 'fold' | 'check' | 'call' | 'raise'

export type StudyUpdate = { operation: 'mark' }
  | { operation: 'recall'; identifier: number; action: ActionKind }
  | { operation: 'note'; seat: string; text: string }

export interface OpponentNote { text: string; hand: number }
export interface SavedDecision {
  id: number
  hand: number
  position: string
  street: string
  stack: number
  put_in: number
  pot: number
  hero_cards: string[]
  community_cards: string[]
  actions: Action[]
  legal_actions: LegalAction[]
  positions_to_act_after_hero: string[]
  current_price_callers: string[] | null
  opponents: { name: string; position: string; effective_stack: number }[]
  recalled_action?: ActionKind
  original?: { type: ActionKind | 'bet'; amount: number | null }
}
export interface TableStudy { marked: boolean; decisions: SavedDecision[]; notes: Record<string, OpponentNote> }

export interface TableStyle {
  version: 1
  tightness: 'tight' | 'balanced' | 'loose'
  opening: 'small' | 'medium' | 'large'
}

export interface Seat { id: string; name: string; stack: number; bet: number; position?: string; profile?: string | null; adaptation?: string | null; isHero?: boolean; isDealer?: boolean; isActive?: boolean; isFolded?: boolean; cards?: string[] }
export interface ActionBefore { pot: number; call: number; stack: number; aggression: number; facing_all_in: boolean }
export interface Action { actor: string; action: string; amount?: number; street?: string; seat_id?: string; position?: string; stack_after?: number; pot_after?: number; before?: ActionBefore; all_in?: boolean; reason_tag?: string | null }
export interface LegalAction { type: ActionKind; amount?: number; min?: number; max?: number; all_in?: boolean; opens_betting?: boolean }
export interface PotAward {
  seat_id: string
  actor: string
  amount: number
  odd_chip: boolean
  hand?: { cards: string[]; rank: string; board_plays: boolean }
}
export interface PotResult { name: string; amount: number; winners: string[]; eligible?: string[]; awards?: PotAward[] }
export interface Contribution {
  seat_id: string
  actor: string
  position: string
  put_in: number
  returned: number
  net: number
  folded: boolean
}
export interface BetRefund { seat_id: string; actor: string; street: string; amount: number; matched: number; after_action: number }
export interface ShowdownHand { seat_id: string; rank: string }
export interface HandResult { reason: 'fold' | 'showdown'; winners: string[]; pot: number; hero_net: number; side_pots?: PotResult[]; contributions?: Contribution[]; hands?: ShowdownHand[]; kicker?: string }
export interface RangeSummary { opponent: string; label: string; top_classes: string[]; value_pct: number; draw_pct: number; air_pct: number; effective_combos: number; confidence: string; public_actions: number; evidence_samples?: number; model_version?: string }
export interface TeachingActionMix { type: ActionKind; percentage: number }
export interface DecisionFacts {
  winnable_pot: number
  to_call: number
  pot_odds_pct: number
  behind: string[]
  opponents: { name: string; position: string; effective_stack: number; all_in: boolean }[]
}
export interface RiverShowdown {
  combinations: number
  win_pct: number
  split_pct: number
  lose_pct: number
}
export interface CoachUse { hint: boolean; answer: boolean; used: boolean }
export type TeachingAdvice =
  | { status: 'ready'; action_mix: TeachingActionMix[]; primary_action: ActionKind; basis?: 'river_price' | 'river_borderline'; raise_to?: number | null; call_amount?: number; weighted_equity_pct?: number | null; equity_ci_pct?: number | null; pot_odds_pct: number; confidence: string; reason?: string; evidence: string[]; disclaimer: string; public_facts?: DecisionFacts; river_showdown?: RiverShowdown | null; table_style?: TableStyle }
  | { status: 'unavailable'; message: string; disclaimer: string }
export interface ReviewDecision { index: number; street: string; position: string; pot: number; to_call: number; pot_odds_pct: number; effective_stack: number; spr?: number | null; hole_cards: string[]; board: string[]; action: string; amount?: number | null; assisted?: boolean; decision_ms?: number | null; attention: string[]; weighted_equity_pct?: number; equity_samples?: number; equity_ci_pct?: number; model_confidence?: string; recommended?: string; range_summaries?: RangeSummary[]; blocker_reasons?: string[]; public_facts?: DecisionFacts; river_showdown?: RiverShowdown | null; coach?: CoachUse }
export interface HandReview { title: string; note: string; decisions: ReviewDecision[] }
export interface SessionLeak { label: string; count: number }
export interface SessionClassBucket { decisions: number; tags: SessionLeak[]; loss_bb: [number, number] }
export type SessionClassifications = Record<string, Record<string, SessionClassBucket>>
export interface TrainingSettings { auto_rebuy: boolean; reveal_all_cards: boolean; auto_show_review?: boolean; teaching_mode: boolean; fixed_depth?: boolean; show_bot_styles?: boolean; independent_practice?: boolean }
export interface TableView { table_version?: number; table_revision?: string; session_persistent?: boolean; table_style?: TableStyle | null; awaiting_setup?: boolean; hand_id: string; street: string; pot: number; blinds?: string; player_count?: number; recommended_buyin?: number; seats: Seat[]; community_cards: string[]; hero_cards?: string[]; hero_id?: string; current_actor?: string; players_to_act_after_hero?: number | null; positions_to_act_after_hero?: string[] | null; current_price_callers?: string[] | null; study?: TableStudy; actions: Action[]; refunds?: BetRefund[]; legal_actions: LegalAction[]; teaching_advice?: TeachingAdvice | null; practice?: { question: string; hint: DecisionFacts | null } | null; review_cards_revealed?: boolean; terminal?: boolean; result?: HandResult | null; review?: HandReview | null; session?: { hands: number; net: number; net_history?: number[]; discipline: string; decision_samples?: number; assisted_samples?: number; coach_events?: Record<keyof CoachUse, number>; top_leaks?: SessionLeak[]; classifications?: SessionClassifications; opponent_adjustment?: 'neutral' | 'overfolding' | 'calling_wide' }; settings?: TrainingSettings }
