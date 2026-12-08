import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { api } from './api'
import type { ActionKind, Seat, TableView, TeachingAdvice } from './types'

vi.mock('./api', () => ({
  api: {
    table: vi.fn(), action: vi.fn(), newTable: vi.fn(), settings: vi.fn(), resetSession: vi.fn(), rebuy: vi.fn(), revealReview: vi.fn(),
  },
}))
afterEach(() => { cleanup(); vi.resetAllMocks() })

const seats: Seat[] = [
  { id: 'hero', name: '你', stack: 40000, bet: 0, isHero: true, position: 'BTN' },
  ...Array.from({ length: 5 }, (_, index) => ({
    id: `bot-${index + 1}`, name: `Bot ${index + 1} · 稳健常客`, stack: 40000, bet: 0, position: 'UTG',
  })),
]

const table: TableView = {
  hand_id: 'hand-2', street: '翻牌前', pot: 150, player_count: 6,
  seats, hero_id: 'hero', current_actor: 'hero', hero_cards: ['A♠', 'K♥'],
  community_cards: [], actions: [],
  legal_actions: [{ type: 'fold' }, { type: 'call', amount: 100 }, { type: 'raise', min: 400, max: 40000 }],
  settings: { auto_rebuy: true, reveal_all_cards: true, teaching_mode: false },
  session: { hands: 0, net: 0, discipline: '保持节奏', decision_samples: 0, assisted_samples: 0 },
}

async function open() {
  vi.mocked(api.table).mockResolvedValue(table)
  render(<App />)
  await screen.findByRole('button', { name: '弃牌' })
}

describe('table request ordering', () => {
  it('reveals one terminal opponent at a time and requires a re-read after a lost response', async () => {
    const settled: TableView = {
      ...table, terminal: true, current_actor: undefined, legal_actions: [], review_cards_revealed: false,
      seats: seats.map(seat => seat.id === 'bot-4' ? { ...seat, isFolded: true } : seat),
      result: { reason: 'fold', winners: ['Bot 1'], pot: 150, hero_net: 0 },
    }
    const firstRevealed: TableView = {
      ...settled,
      seats: settled.seats.map(seat => seat.id === 'bot-4' ? { ...seat, cards: ['8♣', '7♣'] } : seat),
    }
    const bothRevealed: TableView = {
      ...firstRevealed,
      seats: firstRevealed.seats.map(seat => seat.id === 'bot-2' ? { ...seat, cards: ['9♦', '6♦'] } : seat),
    }
    let finish!: (value: TableView) => void
    vi.mocked(api.table).mockResolvedValue(settled)
    vi.mocked(api.revealReview)
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
      .mockRejectedValueOnce(new Error('response lost after execution'))
    render(<App />)

    const first = await screen.findByRole('button', { name: '查看 Bot 4 的底牌' })
    const second = screen.getByRole('button', { name: '查看 Bot 2 的底牌' })
    expect(screen.queryByLabelText('8♣')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('9♦')).not.toBeInTheDocument()
    first.focus()
    fireEvent.click(first)
    expect(second).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(second)
    expect(api.revealReview).toHaveBeenCalledExactlyOnceWith('bot-4')
    expect(screen.getByRole('button', { name: '下一手' })).toBeDisabled()

    await act(async () => finish(firstRevealed))
    expect(first).toHaveFocus()
    expect(first).toHaveAccessibleName('Bot 4 的底牌已公开')
    const firstSeat = within(screen.getByRole('region', { name: /^Bot 4/ }))
    expect(firstSeat.getByLabelText('8♣')).toBeInTheDocument()
    expect(firstSeat.getByLabelText('7♣')).toBeInTheDocument()
    expect(screen.queryByLabelText('9♦')).not.toBeInTheDocument()
    fireEvent.click(first)
    fireEvent.click(second)
    expect(await screen.findByRole('alert')).toHaveTextContent('揭牌没有收到确认')
    expect(second).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(second)
    expect(api.revealReview).toHaveBeenCalledTimes(2)
    expect(api.revealReview).toHaveBeenLastCalledWith('bot-2')

    vi.mocked(api.table).mockResolvedValue(bothRevealed)
    fireEvent.click(screen.getByRole('button', { name: '重新读取牌桌' }))
    await screen.findByRole('button', { name: 'Bot 2 的底牌已公开' })
    const secondSeat = within(screen.getByRole('region', { name: /^Bot 2/ }))
    expect(secondSeat.getByLabelText('9♦')).toBeInTheDocument()
    expect(secondSeat.getByLabelText('6♦')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '下一手' })).toBeEnabled()
  })

  it('settles a confirmed fold immediately and replays the same result without another write', async () => {
    vi.mocked(api.action).mockResolvedValue({
      ...table, terminal: true, current_actor: undefined, legal_actions: [],
      seats: seats.map(seat => seat.isHero ? { ...seat, isFolded: true } : seat),
      actions: [
        { actor: '你', seat_id: 'hero', action: '弃牌', amount: 0, stack_after: 40000, pot_after: 150 },
        { actor: 'Bot 1', seat_id: 'bot-1', action: '加注', amount: 400, stack_after: 39600, pot_after: 550 },
      ],
      result: { reason: 'fold', winners: ['Bot 1'], pot: 150, hero_net: 0 },
    })
    await open()
    expect(screen.queryByRole('button', { name: '查看 Bot 4 的底牌' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '弃牌' }))

    const summary = await screen.findByRole('region', { name: '本手结算' })
    expect(summary).toHaveTextContent('Bot 1 赢得底池')
    expect(screen.getByRole('button', { name: '下一手' })).toBeEnabled()
    expect(screen.queryByLabelText('当前展示动作')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '看弃牌后行动' }))
    expect(screen.getByLabelText('当前展示动作')).toHaveTextContent('Bot 1')
    expect(screen.queryByRole('button', { name: '查看 Bot 4 的底牌' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '下一手' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '返回结算' }))
    expect(screen.getByRole('region', { name: '本手结算' }).textContent).toBe(summary.textContent)
    expect(api.action).toHaveBeenCalledTimes(1)
    expect(api.newTable).not.toHaveBeenCalled()
  })

  it('blocks mouse and keyboard actions while a seat replacement is pending', async () => {
    let finish!: (value: TableView) => void
    vi.mocked(api.newTable).mockImplementation(() => new Promise(resolve => { finish = resolve }))
    await open()

    fireEvent.click(screen.getByRole('button', { name: '训练设置' }))
    fireEvent.click(screen.getByRole('button', { name: '9 人' }))
    fireEvent.click(screen.getByRole('button', { name: '按 9 人重开牌桌' }))

    expect(screen.getByRole('button', { name: '弃牌' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: '弃牌' }))
    fireEvent.keyDown(window, { key: 'f' })
    expect(api.action).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: '教学模式：关' })).toBeDisabled()

    await act(async () => finish({ ...table, player_count: 9 }))
    expect(screen.getByRole('button', { name: '弃牌' })).toBeEnabled()
  })

  it('blocks replacement, settings and duplicate actions while an action is pending', async () => {
    let finish!: (value: TableView) => void
    vi.mocked(api.action).mockImplementation(() => new Promise(resolve => { finish = resolve }))
    await open()

    fireEvent.click(screen.getByRole('button', { name: '弃牌' }))
    fireEvent.click(screen.getByRole('button', { name: '弃牌' }))
    fireEvent.keyDown(window, { key: 'c' })
    expect(api.action).toHaveBeenCalledTimes(1)

    expect(screen.getByRole('button', { name: '新一手' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '训练设置' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '教学模式：关' })).toBeDisabled()
    await act(async () => finish(table))
  })

  it('keeps the recovery notice visible while the authoritative re-read is pending', async () => {
    vi.mocked(api.action).mockRejectedValue(new Error('response lost'))
    await open()
    fireEvent.click(screen.getByRole('button', { name: '弃牌' }))
    await screen.findByRole('alert')

    let finish!: (value: TableView) => void
    vi.mocked(api.table).mockImplementation(() => new Promise(resolve => { finish = resolve }))
    fireEvent.click(screen.getByRole('button', { name: '重新读取牌桌' }))
    expect(screen.getByRole('button', { name: '读取中…' })).toBeDisabled()
    expect(screen.getByRole('alert')).toHaveTextContent('这次行动没有收到确认')

    await act(async () => finish(table))
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
  })

  it('locks the table after a lost action response until an authoritative refresh arrives', async () => {
    vi.mocked(api.action).mockRejectedValue(new Error('response lost'))
    await open()

    fireEvent.click(screen.getByRole('button', { name: '弃牌' }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('这次行动没有收到确认')
    expect(alert).toHaveTextContent('重新读取牌桌')
    expect(screen.getByRole('button', { name: '弃牌' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: '弃牌' }))
    expect(api.action).toHaveBeenCalledTimes(1)

    vi.mocked(api.table).mockResolvedValue(table)
    fireEvent.click(screen.getByRole('button', { name: '重新读取牌桌' }))
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
    expect(screen.getByRole('button', { name: '弃牌' })).toBeEnabled()
  })

  it('shows an explicit stale-snapshot rejection and requires a refresh', async () => {
    vi.mocked(api.action).mockRejectedValue({ code: 'stale_table', status: 409 })
    await open()
    fireEvent.click(screen.getByRole('button', { name: '弃牌' }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('牌桌已在别处更新，本次操作未执行')
    expect(alert).toHaveTextContent('重新读取牌桌')
    expect(screen.getByRole('button', { name: '弃牌' })).toBeDisabled()
    expect(api.action).toHaveBeenCalledTimes(1)

    vi.mocked(api.table).mockResolvedValue({ ...table, hand_id: 'hand-9' })
    fireEvent.click(screen.getByRole('button', { name: '重新读取牌桌' }))
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
    expect(screen.getByRole('button', { name: '弃牌' })).toBeEnabled()
  })
})
const teaching: Extract<TeachingAdvice, { status: 'ready' }> = {
  status: 'ready', primary_action: 'call', call_amount: 100, raise_to: 600,
  action_mix: [], pot_odds_pct: 20, confidence: '中', evidence: [], disclaimer: '模型建议',
}

const learningTable: TableView = {
  ...table,
  settings: { teaching_mode: true, reveal_all_cards: true, auto_rebuy: true },
  teaching_advice: teaching,
  legal_actions: [{ type: 'fold' }, { type: 'check' }, { type: 'call', amount: 100 }, { type: 'raise', min: 600, max: 40000 }],
}

describe('teaching action execution', () => {
  it.each<[ActionKind, string, number | undefined]>([
    ['fold', '按建议弃牌', undefined],
    ['check', '按建议过牌', undefined],
    ['call', '按建议跟注 1 bb', 100],
    ['raise', '按建议加注至 6 bb', 600],
  ])('submits the current %s recommendation once through the normal action path', async (type, text, amount) => {
    let finish!: (value: TableView) => void
    vi.mocked(api.table).mockResolvedValue({ ...learningTable, teaching_advice: { ...teaching, primary_action: type } })
    vi.mocked(api.action).mockImplementation(() => new Promise(resolve => { finish = resolve }))
    render(<App />)

    const button = await screen.findByRole('button', { name: text })
    fireEvent.click(button)
    fireEvent.click(button)
    fireEvent.keyDown(window, { key: 'f' })
    expect(api.action).toHaveBeenCalledExactlyOnceWith(type, amount)
    expect(screen.getByRole('button', { name: '新一手' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '处理中…' })).toBeDisabled()

    await act(async () => finish({
      ...learningTable,
      terminal: true,
      result: { reason: 'fold', hero_net: 0, pot: 150, winners: ['Bot 1'] },
      teaching_advice: null,
    }))
    expect(screen.queryByRole('button', { name: text })).not.toBeInTheDocument()
  })

  it('blocks an out-of-range recommendation without silently changing the price', async () => {
    vi.mocked(api.table).mockResolvedValue({
      ...learningTable,
      teaching_advice: { ...teaching, primary_action: 'raise', raise_to: 500 },
    })
    render(<App />)
    const button = await screen.findByRole('button', { name: '按建议加注至 5 bb' })
    expect(button).toBeDisabled()
    fireEvent.click(button)
    expect(api.action).not.toHaveBeenCalled()
    expect(screen.getByText(/请在行动区手动选择/)).toBeInTheDocument()
  })

  it('does not render the shortcut after teaching is switched off', async () => {
    vi.mocked(api.table).mockResolvedValue(learningTable)
    vi.mocked(api.settings).mockResolvedValue({ ...learningTable, settings: { ...learningTable.settings!, teaching_mode: false } })
    render(<App />)
    await screen.findByRole('button', { name: '按建议跟注 1 bb' })
    fireEvent.click(screen.getByRole('button', { name: '教学模式：开' }))
    await screen.findByRole('button', { name: '教学模式：关' })
    expect(screen.queryByRole('button', { name: /按建议/ })).not.toBeInTheDocument()
  })

  it('keeps an old recommendation disabled after a lost response until the table is re-read', async () => {
    vi.mocked(api.table).mockResolvedValue(learningTable)
    vi.mocked(api.action).mockRejectedValue(new Error('response lost'))
    render(<App />)
    const shortcut = await screen.findByRole('button', { name: '按建议跟注 1 bb' })
    fireEvent.click(shortcut)
    await screen.findByText(/上次行动结果尚未确认/)
    expect(shortcut).toBeDisabled()
    fireEvent.click(shortcut)
    expect(api.action).toHaveBeenCalledTimes(1)

    vi.mocked(api.table).mockResolvedValue({ ...learningTable, hand_id: 'hand-3' })
    fireEvent.click(screen.getByRole('button', { name: '重新读取牌桌' }))
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
    expect(screen.getByRole('button', { name: '按建议跟注 1 bb' })).toBeEnabled()
  })
})

describe('hand lifecycle', () => {
  it.each([false, true])('keeps the terminal next-hand entry locked after a lost response (busted=%s)', async busted => {
    const finished: TableView = {
      ...table, terminal: true, current_actor: undefined, legal_actions: [],
      seats: [{ ...seats[0], stack: busted ? 0 : 40000 }, ...seats.slice(1)],
      result: { reason: 'fold', winners: ['Bot 3'], pot: 600, hero_net: -100 },
    }
    vi.mocked(api.table).mockResolvedValue(finished)
    const operation = busted ? vi.mocked(api.rebuy) : vi.mocked(api.newTable)
    operation.mockRejectedValue(new Error('response lost after execution'))
    render(<App />)
    const next = await screen.findByRole('button', { name: busted ? '补码并开始' : '下一手' })
    fireEvent.click(next)
    await screen.findByRole('alert')
    expect(next).toBeDisabled()
    fireEvent.click(next)
    expect(operation).toHaveBeenCalledTimes(1)

    vi.mocked(api.table).mockResolvedValue(table)
    fireEvent.click(screen.getByRole('button', { name: '重新读取牌桌' }))
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
    expect(screen.getByRole('button', { name: '弃牌' })).toBeEnabled()
  })

  it('offers a rebuy instead of a plain new hand when the hero is busted', async () => {
    const busted: TableView = {
      ...table,
      terminal: true, current_actor: undefined, legal_actions: [], teaching_advice: null,
      seats: [{ ...seats[0], stack: 0, isFolded: true }, ...seats.slice(1)],
      result: { reason: 'fold', winners: ['Bot 3'], pot: 600, hero_net: 0 },
    }
    vi.mocked(api.table).mockResolvedValue(busted)
    vi.mocked(api.rebuy).mockResolvedValue(table)
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: '补码并开始' }))
    expect(api.rebuy).toHaveBeenCalledTimes(1)
    expect(api.newTable).not.toHaveBeenCalled()
  })

  it('starts the next hand with the existing stack when the hero still has chips', async () => {
    const finished: TableView = {
      ...table,
      terminal: true, current_actor: undefined, legal_actions: [], teaching_advice: null,
      result: { reason: 'showdown', winners: ['Bot 2'], pot: 600, hero_net: -100 },
    }
    vi.mocked(api.table).mockResolvedValue(finished)
    vi.mocked(api.newTable).mockResolvedValue(table)
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: '下一手' }))
    expect(api.newTable).toHaveBeenCalledTimes(1)
    expect(api.rebuy).not.toHaveBeenCalled()
  })
})

describe('recovery and settings', () => {
  it('shows a connection screen and retries the initial load', async () => {
    vi.mocked(api.table).mockRejectedValueOnce(new Error('offline')).mockResolvedValue(table)
    render(<App />)
    expect(await screen.findByRole('heading', { name: '连不上本地训练桌' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '重试连接' }))
    expect(await screen.findByRole('button', { name: '弃牌' })).toBeEnabled()
  })

  it('submits settings and reflects the authoritative response', async () => {
    await open()
    vi.mocked(api.settings).mockResolvedValue({ ...table, settings: { ...table.settings!, auto_rebuy: false } })
    fireEvent.click(screen.getByRole('button', { name: '训练设置' }))
    fireEvent.click(screen.getByRole('checkbox', { name: /自动补码/ }))
    expect(api.settings).toHaveBeenCalledWith({ auto_rebuy: false })
    await waitFor(() => expect(screen.getByRole('checkbox', { name: /自动补码/ })).not.toBeChecked())
  })
})
