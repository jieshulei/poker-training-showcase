import { useState } from 'react'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ActionBar } from './components/ActionBar'
import { Coach } from './components/Coach'
import { HandLog } from './components/HandLog'
import { PokerTable } from './components/PokerTable'
import { RevealedHands } from './components/RevealedHands'
import { Review } from './components/Review'
import { Seat } from './components/Seat'
import { SessionPanel } from './components/SessionPanel'
import { SettingsSheet } from './components/SettingsSheet'
import { Settlement } from './components/Settlement'
import { TeachingToggle } from './components/Header'
import type { HandReview, LegalAction, Seat as SeatModel, TableView } from './types'

const seat = (overrides: Partial<SeatModel> = {}): SeatModel => ({
  id: 'bot-1', name: 'Bot 1 · 宽松激进', stack: 40000, bet: 0, ...overrides,
})

const table = (overrides: Partial<TableView> = {}): TableView => ({
  hand_id: 'hand-3', street: '翻牌前', pot: 900, player_count: 6,
  seats: [seat({ id: 'hero', name: '你', isHero: true, position: 'BTN' }), seat()],
  community_cards: [], actions: [], legal_actions: [], hero_cards: ['A♠', 'K♥'],
  ...overrides,
})

describe('ActionBar', () => {
  it.each(['401', '25.251'])('does not submit a different price via R for invalid input %s', value => {
    const onAction = vi.fn()
    render(<ActionBar actions={[{ type: 'raise', min: 600, max: 40000 }]} disabled={false} onAction={onAction} />)
    fireEvent.click(screen.getByRole('button', { name: '加注…' }))
    fireEvent.change(screen.getByLabelText('加注尺度（bb）'), { target: { value } })
    expect(screen.getByRole('button', { name: /^加注至/ })).toBeDisabled()
    fireEvent.keyDown(window, { key: 'r' })
    expect(onAction).not.toHaveBeenCalled()
  })

  it.each(['25.25', '25.29'])('shows and submits the exact integer-chip amount for %s bb', value => {
    const onAction = vi.fn()
    render(<ActionBar actions={[{ type: 'raise', min: 600, max: 40000 }]} disabled={false} onAction={onAction} />)
    fireEvent.click(screen.getByRole('button', { name: '加注…' }))
    fireEvent.change(screen.getByLabelText('加注尺度（bb）'), { target: { value } })
    fireEvent.click(screen.getByRole('button', { name: `加注至 ${value} bb` }))
    expect(onAction).toHaveBeenCalledExactlyOnceWith('raise', value === '25.25' ? 2525 : 2529)
  })

  it('shows only legal actions and respects the disabled state', () => {
    const actions: LegalAction[] = [{ type: 'fold' }, { type: 'call', amount: 200 }, { type: 'raise', min: 600, max: 4000 }]
    render(<ActionBar actions={actions} disabled onAction={() => undefined} />)
    expect(screen.getByRole('button', { name: '弃牌' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '跟注 2 bb' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: /过牌/ })).not.toBeInTheDocument()
    expect(screen.getByLabelText('加注尺度（bb）')).toHaveAttribute('min', '6')
  })

  it('requires explicit confirmation even when the only raise is a short all-in', () => {
    const onAction = vi.fn()
    const actions: LegalAction[] = [{ type: 'fold' }, { type: 'raise', min: 40000, max: 40000, all_in: true }]
    render(<ActionBar actions={actions} disabled={false} onAction={onAction} />)
    fireEvent.click(screen.getByRole('button', { name: '加注…' }))
    expect(screen.getByLabelText('加注尺度（bb）')).toHaveAttribute('min', '400')
    fireEvent.click(screen.getByRole('button', { name: '选全下 400 bb' }))
    expect(onAction).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '确认全下至 400 bb' }))
    expect(onAction).toHaveBeenCalledExactlyOnceWith('raise', 40000)
  })

  it('fills the raise input from a legal pot preset', () => {
    const actions: LegalAction[] = [{ type: 'fold' }, { type: 'call', amount: 200 }, { type: 'raise', min: 400, max: 4000 }]
    render(<ActionBar actions={actions} disabled={false} onAction={() => undefined} pot={1000} />)
    fireEvent.click(screen.getByRole('button', { name: '加注…' }))
    fireEvent.click(screen.getByRole('button', { name: /满池/ }))
    expect(screen.getByLabelText('加注尺度（bb）')).toHaveValue(14)
    fireEvent.click(screen.getByRole('button', { name: /1\/3 池/ }))
    expect(screen.getByLabelText('加注尺度（bb）')).toHaveValue(6)
  })

  it('includes chips already invested on the street when calculating a re-raise', () => {
    const actions: LegalAction[] = [{ type: 'fold' }, { type: 'call', amount: 200 }, { type: 'raise', min: 700, max: 4000 }]
    render(<ActionBar actions={actions} disabled={false} onAction={() => undefined} pot={1000} streetPutIn={300} />)
    fireEvent.click(screen.getByRole('button', { name: '加注…' }))
    fireEvent.click(screen.getByRole('button', { name: /满池/ }))
    expect(screen.getByLabelText('加注尺度（bb）')).toHaveValue(17)
  })

  it('only lists legal opening sizes and shows the additional chips above a posted blind', () => {
    const actions: LegalAction[] = [{ type: 'check' }, { type: 'raise', min: 1200, max: 10000, all_in: true }]
    render(<ActionBar actions={actions} disabled={false} onAction={() => undefined}
      preflop opening="large" streetPutIn={100} hero={{ id: 'hero', name: '你', stack: 9900, bet: 100 }} />)
    fireEvent.click(screen.getByRole('button', { name: '加注…' }))
    const presets = screen.getByLabelText('加注尺度预设')
    expect(presets).not.toHaveTextContent(/^10 bb/)
    fireEvent.click(screen.getByRole('button', { name: /^15 bb$/ }))
    expect(screen.getByRole('button', { name: '加注至 15 bb' })).toBeEnabled()
    expect(screen.getByLabelText('本次加注明细')).toHaveTextContent(/本次再投14 bb行动后剩余85 bb/)
  })

  it('clamps a stale bb input when a re-raise changes the legal minimum', () => {
    const onAction = vi.fn()
    const { rerender } = render(<ActionBar actions={[{ type: 'raise', min: 600, max: 4000 }]} disabled={false} onAction={onAction} />)
    fireEvent.click(screen.getByRole('button', { name: '加注…' }))
    fireEvent.change(screen.getByLabelText('加注尺度（bb）'), { target: { value: '9' } })
    rerender(<ActionBar actions={[{ type: 'raise', min: 4500, max: 10000 }]} disabled={false} onAction={onAction} />)
    expect(screen.getByLabelText('加注尺度（bb）')).toHaveValue(45)
    fireEvent.click(screen.getByRole('button', { name: '加注至 45 bb' }))
    expect(onAction).toHaveBeenCalledWith('raise', 4500)
  })

  it('folds with F, calls or checks with C, opens sizing with R and selects all-in with A', () => {
    const onAction = vi.fn()
    const { rerender } = render(<ActionBar actions={[{ type: 'fold' }, { type: 'call', amount: 200 }]} disabled={false} onAction={onAction} />)
    fireEvent.keyDown(window, { key: 'f' })
    expect(onAction).toHaveBeenCalledWith('fold')
    fireEvent.keyDown(window, { key: 'c' })
    expect(onAction).toHaveBeenCalledWith('call', 200)

    rerender(<ActionBar actions={[{ type: 'fold' }, { type: 'check' }]} disabled={false} onAction={onAction} />)
    fireEvent.keyDown(window, { key: 'c' })
    expect(onAction).toHaveBeenCalledWith('check', undefined)

    rerender(<ActionBar actions={[{ type: 'fold' }, { type: 'raise', min: 400, max: 40000, all_in: true }]} disabled={false} onAction={onAction} />)
    fireEvent.keyDown(window, { key: 'r' })
    expect(onAction).not.toHaveBeenCalledWith('raise', 400)
    expect(screen.getByRole('button', { name: '加注…' })).toHaveAttribute('aria-expanded', 'true')
    fireEvent.keyDown(window, { key: 'Escape' })
    fireEvent.keyDown(window, { key: 'a' })
    expect(screen.getByRole('button', { name: '确认全下至 400 bb' })).toBeVisible()
    expect(onAction).not.toHaveBeenCalledWith('raise', 40000)
  })

  it('does not trigger shortcuts while typing, with modifiers, repeats or when disabled', () => {
    const onAction = vi.fn()
    const actions: LegalAction[] = [{ type: 'fold' }, { type: 'raise', min: 400, max: 40000 }]
    const { rerender } = render(<ActionBar actions={actions} disabled={false} onAction={onAction} />)
    fireEvent.click(screen.getByRole('button', { name: '加注…' }))
    const input = screen.getByLabelText('加注尺度（bb）')
    input.focus()
    fireEvent.keyDown(input, { key: 'r' })
    expect(onAction).not.toHaveBeenCalled()

    fireEvent.keyDown(window, { key: 'f', repeat: true })
    fireEvent.keyDown(window, { key: 'f', shiftKey: true })
    expect(onAction).not.toHaveBeenCalled()

    rerender(<ActionBar actions={actions} disabled onAction={onAction} />)
    fireEvent.keyDown(window, { key: 'f' })
    expect(onAction).not.toHaveBeenCalled()
  })

  it('focuses the sizing field from the desktop raise entry', () => {
    render(<ActionBar actions={[{ type: 'fold' }, { type: 'raise', min: 400, max: 40000 }]} disabled={false} onAction={() => undefined} />)
    fireEvent.click(screen.getByRole('button', { name: '加注…' }))
    expect(screen.getByLabelText('加注尺度（bb）')).toHaveFocus()
  })

  it('shows the current pot threshold for a regular call and skips it for a short all-in', () => {
    const common = { pot: 2100, disabled: false, priceCallers: [], onAction: vi.fn() }
    const { rerender } = render(<ActionBar {...common} actions={[{ type: 'call', amount: 1850 }]} />)
    expect(screen.getByText('跟注门槛').parentElement).toHaveTextContent('46.8%')
    expect(screen.queryByText('本价已跟 0 人')).not.toBeInTheDocument()

    rerender(<ActionBar {...common} actions={[{ type: 'call', amount: 400, all_in: true }]} />)
    fireEvent.click(screen.getByRole('button', { name: '跟注全下 4 bb' }))
    expect(common.onAction).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '取消全下确认' }))
    fireEvent.keyDown(window, { key: 'a' })
    fireEvent.keyDown(window, { key: 'c', repeat: true })
    expect(common.onAction).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '确认跟注全下 4 bb' }))
    expect(common.onAction).toHaveBeenCalledExactlyOnceWith('call', 400)
    expect(screen.getByText('跟注门槛').parentElement).toHaveTextContent('—')
  })
})

describe('Seat', () => {
  it('renders a terminal opponent hand and colors red suits', () => {
    render(<Seat seat={seat({ cards: ['A♠', 'A♥'] })} />)
    expect(screen.getByLabelText('A♠')).toBeInTheDocument()
    expect(screen.getByLabelText('A♥')).toHaveClass('card--red')
  })

  it('shows a bounded session adjustment without replacing the role label', () => {
    render(<Seat seat={seat({ adaptation: '已调整 · 增加施压频率' })} />)
    expect(screen.getByText('Bot 1')).toBeInTheDocument()
    expect(screen.getByText('宽松激进')).toBeInTheDocument()
    expect(screen.getByText('已调整')).toHaveAttribute('title', '已调整 · 增加施压频率')
  })

  it('keeps full identity accessible and distinguishes committed chips from a call price', () => {
    const player = seat({ id: 'bot-4', name: 'Bot 4 · 筹码压力型', stack: 39500, bet: 500 })
    const { rerender } = render(<Seat seat={player} />)
    expect(screen.getByRole('region', { name: 'Bot 4 · 筹码压力型，筹码 395 bb，本街已投 5 bb' })).toBeInTheDocument()
    expect(screen.getByText('Bot 4')).toBeInTheDocument()
    expect(screen.getByText('筹码压力型')).toBeInTheDocument()
    expect(screen.getByTitle('本街已投 5 bb')).toHaveTextContent('5 bb')
    expect(screen.queryByText(/需下注/)).not.toBeInTheDocument()

    rerender(<Seat seat={{ ...player, position: 'SB', bet: 50 }} />)
    const small = screen.getByTitle('本街已投 0.5 bb')
    expect(small.querySelectorAll('.seat__chip')).toHaveLength(1)
    rerender(<Seat seat={{ ...player, position: 'BB', bet: 100 }} />)
    const big = screen.getByTitle('本街已投 1 bb')
    expect(big.querySelectorAll('.seat__chip')).toHaveLength(2)
    rerender(<Seat seat={{ ...player, bet: 300000 }} />)
    expect(screen.getByTitle('本街已投 3,000 bb').querySelectorAll('.seat__chip')).toHaveLength(6)
    rerender(<Seat seat={{ ...player, bet: 0 }} />)
    expect(screen.queryByTitle(/^本街已投/)).not.toBeInTheDocument()
  })

  it('shows the hero cards instead of card backs and marks a folded hero', () => {
    render(<Seat seat={seat({ name: '你', isHero: true, isFolded: true })} heroCards={['Q♠', 'J♠']} />)
    expect(screen.getByLabelText('Q♠')).toBeInTheDocument()
    expect(screen.getByText('已弃牌')).toBeInTheDocument()
  })
})

describe('Coach', () => {
  const advice = {
    status: 'ready' as const, primary_action: 'raise' as const, raise_to: 900,
    action_mix: [{ type: 'fold' as const, percentage: 12 }, { type: 'call' as const, percentage: 28 }, { type: 'raise' as const, percentage: 60 }],
    weighted_equity_pct: 58.2, equity_ci_pct: 5.1, pot_odds_pct: 25,
    confidence: '中', reason: '当前牌型较强，主动加注，争取让较弱的牌继续付出筹码。',
    evidence: ['BTN · SPR 12.4', '范围权益 58.2% ± 5.1% · 底池赔率 25.0%'],
    disclaimer: '范围模型估计，非精确 GTO。',
  }

  it('leads with one plain-language recommendation and keeps model detail collapsed', () => {
    render(<Coach advice={advice} suggested={{ type: 'raise', amount: 900 }} locked={false} busy={false} onApply={() => undefined} />)
    expect(screen.getByText(/这一步怎么打/)).toBeInTheDocument()
    expect(screen.getByText('建议加注至 9 bb')).toBeInTheDocument()
    expect(screen.getByText('当前牌型较强，主动加注，争取让较弱的牌继续付出筹码。')).toBeInTheDocument()
    const detail = screen.getByText('查看依据').closest('details')
    expect(detail).not.toHaveAttribute('open')
    fireEvent.click(screen.getByText('查看依据'))
    expect(screen.getByText('60%')).toBeInTheDocument()
    expect(screen.getByText(/置信度/)).toBeInTheDocument()
    expect(screen.getByText(/非精确 GTO/)).toBeInTheDocument()
  })

  it('disables the shortcut when the tip no longer matches legal prices', () => {
    render(<Coach advice={advice} suggested={null} locked={false} busy={false} onApply={() => undefined} />)
    expect(screen.getByRole('button', { name: '按建议加注至 9 bb' })).toBeDisabled()
    expect(screen.getByText(/请在行动区手动选择/)).toBeInTheDocument()
  })

  it('explains an unconfirmed action and keeps the shortcut disabled', () => {
    render(<Coach advice={advice} suggested={{ type: 'raise', amount: 900 }} locked busy={false} onApply={() => undefined} />)
    expect(screen.getByRole('button', { name: '按建议加注至 9 bb' })).toBeDisabled()
    expect(screen.getByText(/重新读取牌桌后再使用建议/)).toBeInTheDocument()
  })

  it('keeps the recovery message clear when advice is unavailable', () => {
    render(<Coach
      advice={{ status: 'unavailable', message: '教学建议暂不可用。', disclaimer: '范围模型估计，非精确 GTO。' }}
      suggested={null} locked={false} busy={false} onApply={() => undefined}
    />)
    expect(screen.getByText(/仍然可以照常选择动作/)).toBeInTheDocument()
  })
})

describe('Settlement', () => {
  it('reports hero net after removing hero contributions', () => {
    const revealed = seat({ id: 'bot-2', name: 'Bot 2', cards: ['A♠', 'A♥'] })
    render(<Settlement seats={[revealed]} result={{ reason: 'showdown', winners: ['你', 'Bot 2'], pot: 2000, hero_net: 800,
      side_pots: [], hands: [{ seat_id: revealed.id, rank: '一对' }] }} heroFolded={false} handId="hand-4" busted={false} pending={false} onNext={() => undefined} />)
    expect(screen.getByText('你净赢 8 bb')).toBeInTheDocument()
    expect(screen.getByText(/你、Bot 2 赢得底池 20 bb/)).toBeInTheDocument()
    expect(screen.getByText('摊牌结算')).toBeInTheDocument()
    expect(within(screen.getByRole('group', { name: 'Bot 2亮牌' })).getByText('一对')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '下一手' })).toBeEnabled()
  })

  it('reports a net loss when hero did not win the pot', () => {
    render(<Settlement result={{ reason: 'fold', winners: ['Bot 3'], pot: 600, hero_net: -150 }} heroFolded={false} busted={false} pending={false} onNext={() => undefined} />)
    expect(screen.getByText('你净亏 1.5 bb')).toBeInTheDocument()
    expect(screen.getByText('弃牌结算')).toBeInTheDocument()
  })

  it('distinguishes a zero-cost fold from a tied pot', () => {
    render(<Settlement result={{ reason: 'showdown', winners: ['Bot 3'], pot: 600, hero_net: 0 }} heroFolded handId="hand-7" busted={false} pending={false} onNext={() => undefined} />)
    expect(screen.getByText('你已弃牌')).toBeInTheDocument()
    expect(screen.getByText('本手净变化 0 bb')).toBeInTheDocument()
    expect(screen.queryByText('本手平手')).not.toBeInTheDocument()
  })

  it('keeps a folded blind loss and an uncontested settlement explicit', () => {
    render(<Settlement result={{ reason: 'fold', winners: ['Bot 3'], pot: 600, hero_net: -50 }} heroFolded busted={false} pending={false} onNext={() => undefined} />)
    expect(screen.getByText('你已弃牌')).toBeInTheDocument()
    expect(screen.getByText('你净亏 0.5 bb')).toBeInTheDocument()
    expect(screen.getByText('弃牌结算')).toBeInTheDocument()
  })

  it('describes a zero-net showdown without claiming a split pot', () => {
    render(<Settlement result={{ reason: 'showdown', winners: ['你', 'Bot 3'], pot: 600, hero_net: 0 }} heroFolded={false} busted={false} pending={false} onNext={() => undefined} />)
    expect(screen.getByText('本手净变化 0 bb')).toBeInTheDocument()
    expect(screen.getByText(/你、Bot 3 赢得底池/)).toBeInTheDocument()
  })

  it('lists side pots as separate facts and offers a rebuy when busted', () => {
    const onNext = vi.fn()
    render(<Settlement
      result={{ reason: 'showdown', winners: ['你'], pot: 3000, hero_net: 1200, side_pots: [{ name: '主池', amount: 2000, winners: ['你'] }, { name: '边池 1', amount: 1000, winners: ['Bot 2'] }] }}
      heroFolded={false} busted pending={false} onNext={onNext}
    />)
    expect(screen.getByText('主池')).toBeInTheDocument()
    expect(screen.getByText('边池 1')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '补码并开始' }))
    expect(onNext).toHaveBeenCalled()
  })
})

describe('RevealedHands and Review', () => {
  it('shows folded cards after the hand and keeps them out of a live hand', () => {
    const revealed: TableView = table({
      terminal: true,
      seats: [seat({ id: 'bot-1', isFolded: true, cards: ['A♥', 'J♥'] })],
      result: { reason: 'fold', winners: ['Bot 2'], pot: 600, hero_net: 0 },
    })
    const { rerender } = render(<RevealedHands table={revealed} />)
    expect(screen.getByLabelText('A♥')).toBeInTheDocument()
    expect(screen.getByText('已弃牌')).toBeInTheDocument()
    rerender(<RevealedHands table={{ ...revealed, terminal: false }} />)
    expect(screen.queryByLabelText('A♥')).not.toBeInTheDocument()
    rerender(<RevealedHands table={{ ...revealed, seats: [seat({ cards: undefined })] }} />)
    expect(screen.queryByRole('heading', { name: '本手底牌' })).not.toBeInTheDocument()
  })

  it('shows one takeaway first and keeps numerical evidence collapsed', () => {
    const review: HandReview = {
      title: '本手重点', note: '最多保留两个值得下一手改进的决策。', decisions: [{
        index: 1, street: '翻牌前', position: 'BTN', pot: 150, to_call: 100,
        pot_odds_pct: 40, effective_stack: 40000, spr: 266.7, hole_cards: ['A♠', 'J♠'],
        board: [], action: '跟注', amount: 100, decision_ms: 1250, assisted: true,
        weighted_equity_pct: 43.5, equity_ci_pct: 6.2, equity_samples: 160,
        model_confidence: '低', recommended: '临界决策：范围误差可能改变答案',
        range_summaries: [{
          opponent: 'Bot 2', label: '较宽：Ax、同花牌与连张较多', top_classes: ['AKs 3%', 'AQs 2%'],
          value_pct: 32, draw_pct: 18, air_pct: 50, effective_combos: 620, confidence: '低',
          public_actions: 1, evidence_samples: 1, model_version: 'weighted-range-v2',
        }],
        blocker_reasons: [], attention: ['翻前跟入：复盘时比较加注或弃牌'],
      }],
    }
    render(<Review review={review} />)
    expect(screen.getByText('翻牌前 · BTN')).toBeInTheDocument()
    expect(screen.getByText('你：跟注 1 bb')).toBeInTheDocument()
    expect(screen.getByText('教学辅助')).toBeInTheDocument()
    expect(screen.getByText(/翻前跟入/)).toBeInTheDocument()
    expect(screen.getByText(/^面对该价格的跟弃参考/)).toBeInTheDocument()
    const detail = screen.getByText('查看数字与范围依据').closest('details')
    expect(detail).not.toHaveAttribute('open')
    fireEvent.click(screen.getByText('查看数字与范围依据'))
    expect(screen.getByText(/跟注门槛 40%/)).toBeInTheDocument()
    expect(screen.getByText('范围权益 43.5%')).toBeInTheDocument()
    expect(screen.getByText(/查看当时对手范围假设/)).toBeInTheDocument()
    fireEvent.click(screen.getByText(/查看当时对手范围假设/))
    expect(screen.getByText('范围 V2 · 1 个公开行动证据 · 置信度 低')).toBeInTheDocument()
  })

  it('shows a useful empty state when the hand has no high-priority mistake', () => {
    render(<Review review={{ title: '本手重点', note: '最多两个重点。', decisions: [] }} />)
    expect(screen.getByText('本手没有高优先级问题，继续保持当前节奏。')).toBeInTheDocument()
  })
})

describe('live table', () => {
  it('distinguishes the raise from a call to the same amount and resets the street cues', () => {
    const raised = table({
      street: '河牌',
      seats: [
        seat({ id: 'hero', name: '你', isHero: true }),
        seat({ name: 'Bot 1 · 极化攻击', bet: 2400, position: 'CO' }),
        seat({ id: 'bot-2', name: 'Bot 2 · 宽松跟注', stack: 0, bet: 2400 }),
      ],
      actions: [
        { actor: 'Bot 1 · 极化攻击', action: '下注', amount: 500, street: '转牌' },
        { actor: 'Bot 1 · 极化攻击', action: '加注', amount: 2400, street: '河牌' },
        { actor: 'Bot 2 · 宽松跟注', action: '跟注', amount: 2400, street: '河牌', all_in: true },
      ],
      legal_actions: [{ type: 'fold' }, { type: 'call', amount: 1700 }],
    })
    const { rerender } = render(<PokerTable table={raised} heroTurn />)
    const board = screen.getByRole('group', { name: '公共牌与底池' })
    expect(board).toHaveTextContent(/需跟\s*17 bb/)
    expect(within(board).getByText('Bot 1')).toBeInTheDocument()
    expect(within(board).getByText('CO')).toBeInTheDocument()
    expect(within(board).getByText('极化攻击')).toBeInTheDocument()
    expect(within(board).getByText('加注至 24 bb')).toBeInTheDocument()
    const aggressor = screen.getByRole('region', { name: /^Bot 1/ })
    expect(aggressor).toHaveClass('seat--sets-price')
    expect(within(aggressor).getByText('加注至 24 bb')).toBeInTheDocument()
    expect(screen.getByRole('region', { name: /^Bot 2/ })).toHaveTextContent('全下 24 bb')
    expect(within(aggressor).queryByText('下注 5 bb')).not.toBeInTheDocument()

    rerender(<PokerTable table={{ ...raised, street: '翻牌', legal_actions: [{ type: 'check' }] }} heroTurn />)
    expect(screen.queryByText('加注至 24 bb')).not.toBeInTheDocument()
    expect(screen.queryByText('需跟')).not.toBeInTheDocument()
  })
})

describe('HandLog', () => {
  it('groups the hand by street and makes cumulative amounts explicit', () => {
    const log = table({
      street: '翻牌', pot: 600,
      actions: [
        { actor: 'Bot 2 · 稳健常客', action: '加注', amount: 300, street: '翻牌前', position: 'UTG' },
        { actor: '你', action: '跟注', amount: 300, street: '翻牌前' },
        { actor: 'Bot 2 · 稳健常客', action: '过牌', street: '翻牌' },
        { actor: 'Bot 3 · 筹码压力型', action: '下注', amount: 500, street: '翻牌', all_in: true, reason_tag: 'stack_to_pot_commit' },
      ],
    })
    function LogHarness() {
      const [open, setOpen] = useState(false)
      return <HandLog table={log} open={open} onOpenChange={setOpen} />
    }
    render(<LogHarness />)
    expect(screen.getByText('本手行动线').closest('details')).not.toHaveAttribute('open')
    fireEvent.click(screen.getByText('本手行动线'))
    expect(screen.getByRole('heading', { name: '翻牌前' })).toBeInTheDocument()
    expect(screen.getAllByText('Bot 2')).toHaveLength(2)
    expect(screen.getByText('UTG').closest('li')).toHaveTextContent('加注至 3 bb')
    expect(screen.getByText('加注至 3 bb')).toBeInTheDocument()
    expect(screen.getByText('跟注至 3 bb')).toBeInTheDocument()
    expect(screen.getByText('过牌')).toBeInTheDocument()
    expect(screen.getByText('全下')).toBeInTheDocument()
    expect(screen.getByText('筹码压力').getAttribute('title')).toContain('不是牌力保证')
  })
})

describe('SessionPanel', () => {
  it('separates independent and assisted samples and shows the primary leak', () => {
    const sessionTable = table({
      session: {
        hands: 4, net: 1250, net_history: [-30, 55, -12, 137], discipline: '保持节奏',
        decision_samples: 9, assisted_samples: 2, top_leaks: [{ label: '高价格跟注', count: 3 }],
        opponent_adjustment: 'overfolding',
      },
    })
    render(<SessionPanel table={sessionTable} />)
    expect(screen.getByText('本次训练').closest('details')).not.toHaveAttribute('open')
    fireEvent.click(screen.getByText('本次训练'))
    expect(screen.getByText('记录净结果').parentElement).toHaveTextContent('+12.5 bb')
    expect(screen.getByText('9')).toBeInTheDocument()
    expect(screen.getByText('2')).toBeInTheDocument()
    expect(screen.getByText('高价格跟注')).toBeInTheDocument()
    expect(screen.getByText('对手已根据你的公开行动做有限调整。')).toBeInTheDocument()
    expect(screen.getByRole('region', { name: '本次训练净结果曲线' })).toBeInTheDocument()
    expect(screen.getByText('第 4 手累计')).toBeInTheDocument()
    expect(screen.getByText('137 bb')).toBeInTheDocument()
    fireEvent.click(screen.getByText(/详细统计/))
  })

  it('renders dimension breakdowns with tags and estimated loss ranges', () => {
    const sessionTable = table({
      session: {
        hands: 3, net: -350, discipline: '保持节奏',
        classifications: {
          position: { BTN: { decisions: 3, tags: [{ label: '高价格跟注', count: 2 }], loss_bb: [0, 4.2] } },
          street: { 翻牌前: { decisions: 2, tags: [], loss_bb: [0, 0] } },
          pot_type: { 单加注: { decisions: 4, tags: [], loss_bb: [0, 0] } },
          stack: { 超深码: { decisions: 1, tags: [], loss_bb: [0, 0] } },
        },
      },
    })
    render(<SessionPanel table={sessionTable} />)
    fireEvent.click(screen.getByText('本次训练'))
    fireEvent.click(screen.getByText(/详细统计/))
    expect(screen.getByText('位置')).toBeInTheDocument()
    expect(screen.getByText('街道')).toBeInTheDocument()
    expect(screen.getByText('底池类型')).toBeInTheDocument()
    expect(screen.getByText('有效筹码')).toBeInTheDocument()
    expect(screen.getByText('BTN')).toBeInTheDocument()
    expect(screen.getByText('BTN').closest('li')).toHaveTextContent('3 决策')
    expect(screen.getByText(/高价格跟注×2/)).toBeInTheDocument()
    expect(screen.getByText('估损 0.0–4.2bb')).toBeInTheDocument()
  })

  it('shows an empty hint before any independent decisions are archived', () => {
    render(<SessionPanel table={table({ session: { hands: 0, net: 0, discipline: '保持节奏' } })} />)
    fireEvent.click(screen.getByText('本次训练'))
    fireEvent.click(screen.getByText(/详细统计/))
    expect(screen.getByText(/完成更多独立决策后生成分类统计/)).toBeInTheDocument()
  })
})

describe('SettingsSheet', () => {
  const base = table({
    player_count: 6, recommended_buyin: 80000,
    seats: Array.from({ length: 6 }, (_, index) => seat({ id: `seat-${index}`, name: `玩家 ${index}`, stack: 40000, isHero: index === 0 })),
  })

  it('offers 6–9 total seats and warns that changing seats restarts the table', () => {
    const onSeats = vi.fn()
    const onClose = vi.fn()
    render(<SettingsSheet open table={base} busy={false} unconfirmed={false} onClose={onClose} onSettings={() => undefined} onSeats={onSeats} onStyle={() => undefined} onReset={() => undefined} onRebuy={() => undefined} />)
    expect(screen.getByText('当前已是 6 人桌')).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: '9 人' }))
    expect(screen.getByText(/换人数会重开牌桌/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '按 9 人重开牌桌' }))
    expect(onSeats).toHaveBeenCalledWith(9)
    expect(onClose).toHaveBeenCalled()
  })

  it('expands functional training settings and submits toggle changes', () => {
    const onSettings = vi.fn()
    render(<SettingsSheet open table={{ ...base, recommended_buyin: 40000 }} busy={false} unconfirmed={false} onClose={() => undefined} onSettings={onSettings} onSeats={() => undefined} onStyle={() => undefined} onReset={() => undefined} onRebuy={() => undefined} />)
    expect(screen.getByText(/当前建议 400 bb/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('checkbox', { name: /自动补码/ }))
    expect(onSettings).toHaveBeenCalledWith({ auto_rebuy: false })
    expect(screen.getByRole('checkbox', { name: /结束后看所有底牌/ })).toBeChecked()
    fireEvent.click(screen.getByRole('checkbox', { name: /教学模式/ }))
    expect(onSettings).toHaveBeenCalledWith({ teaching_mode: true })
  })

  it('asks for confirmation before clearing the session', () => {
    const onReset = vi.fn()
    render(<SettingsSheet open table={base} busy={false} unconfirmed={false} onClose={() => undefined} onSettings={() => undefined} onSeats={() => undefined} onStyle={() => undefined} onReset={onReset} onRebuy={() => undefined} />)
    fireEvent.click(screen.getByRole('button', { name: '清空本次训练统计' }))
    expect(screen.getByText(/确定吗/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '确认清空' }))
    expect(onReset).toHaveBeenCalled()
  })

  it('offers the rebuy path only when the hero is busted', () => {
    const onRebuy = vi.fn()
    const busted = table({
      terminal: true, player_count: 6, recommended_buyin: 40000,
      seats: [seat({ id: 'hero', name: '你', isHero: true, stack: 0 })],
    })
    render(<SettingsSheet open table={busted} busy={false} unconfirmed={false} onClose={() => undefined} onSettings={() => undefined} onSeats={() => undefined} onStyle={() => undefined} onReset={() => undefined} onRebuy={onRebuy} />)
    fireEvent.click(screen.getByRole('button', { name: '补至 400 bb 并开始新一手' }))
    expect(onRebuy).toHaveBeenCalled()
  })
})

describe('TeachingToggle', () => {
  it('toggles the teaching setting and exposes its state', () => {
    const onToggle = vi.fn()
    const { rerender } = render(<TeachingToggle enabled={false} disabled={false} onToggle={onToggle} />)
    const button = screen.getByRole('button', { name: '教学模式：关' })
    expect(button).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(button)
    expect(onToggle).toHaveBeenCalledWith(true)
    rerender(<TeachingToggle enabled disabled onToggle={onToggle} />)
    expect(screen.getByRole('button', { name: '教学模式：开' })).toBeDisabled()
  })
})

describe('PokerTable', () => {
  it('lays out every seat, five board slots and the authoritative pot', () => {
    const nine = table({
      player_count: 9, pot: 1500,
      seats: Array.from({ length: 9 }, (_, index) => seat({ id: index === 0 ? 'hero' : `bot-${index}`, name: index === 0 ? '你' : `Bot ${index} · 稳健常客`, isHero: index === 0 })),
      community_cards: ['A♠', 'K♥', '7♦'],
      result: null,
    })
    render(<PokerTable table={nine} heroTurn={false} />)
    expect(screen.getAllByRole('region', { name: /筹码/ })).toHaveLength(9)
    expect(screen.getAllByLabelText('未发牌')).toHaveLength(2)
    expect(screen.getByText('15 bb')).toBeInTheDocument()
  })

  it('shows the settled pot instead of zero after the hand', () => {
    render(<PokerTable table={table({ terminal: true, pot: 0, result: { reason: 'fold', winners: ['Bot 3'], pot: 11500, hero_net: 0 } })} heroTurn={false} />)
    expect(screen.getByText('115 bb')).toBeInTheDocument()
    expect(screen.queryByText('0 bb')).not.toBeInTheDocument()
  })
})
