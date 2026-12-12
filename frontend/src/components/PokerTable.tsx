import { actionLabel, positionLabel } from '../turnRead'
import { useLayoutEffect, useRef, type CSSProperties, type ReactNode } from 'react'
import type { Action, HandResult, TableView } from '../types'
import { actionText, chip, facingWager, seatIsWinner, splitSeatName } from '../format'
import { revealStart, type PlaybackStep } from '../tablePlayback'
import { PlayingCard } from './PlayingCard'
import { Seat } from './Seat'

function seatPosition(index: number, count: number) {
  const angle = (90 - (360 / count) * index) * Math.PI / 180
  const x = Math.cos(angle)
  const y = Math.sin(angle)
  const vertical = Math.abs(y) >= Math.abs(x)
  const edge = Math.max(Math.abs(x), Math.abs(y))
  // Keep upper wagers on the outer half of each seat so they clear the pot labels.
  const horizontalOffset = vertical ? (y < 0 ? -46 : 18) : 84
  const style = {
    '--seat-x': `${50 + 38 * x}%`,
    '--seat-y': `${50 + 40 * y}%`,
    '--wager-x': `${50 - horizontalOffset * x / edge}%`,
    '--wager-y': vertical ? (y < 0 ? 'calc(100% + 17px)' : '-17px') : `${50 - 38 * y / edge}%`,
  } as CSSProperties
  if (index === 0) return { style }

  // Hero is bottom center. Keep table order going counterclockwise from Hero.
  const farCount = Math.ceil((count - 1) / 2)
  const nearCount = count - 1 - farCount
  const nearRight = Math.floor(nearCount / 2)
  const lastFarSeat = nearRight + farCount
  const isFar = index > nearRight && index <= lastFarSeat
  const rowCount = isFar ? farCount : nearCount
  const column = isFar ? lastFarSeat - index
    : index <= nearRight ? nearCount - nearRight + index - 1 : index - lastFarSeat - 1
  const corner = rowCount >= 3 && (column === 0 || column === rowCount - 1)

  return {
    mobileRim: isFar ? 'far' as const : 'near' as const,
    style: {
      ...style,
      '--seat-row': isFar ? 1 : 3,
      '--seat-column': 5 - rowCount + column * 2,
      '--seat-arc': corner ? (isFar ? '9px' : '-8px') : '0px',
    } as CSSProperties,
  }
}

export function PokerTable({ table, status: pendingStatus, heroTurn, presentation, actionLine, onNote, onReveal, revealDisabled }: {
  table: TableView
  status?: string
  immersive?: boolean
  onNote?: (seat: string) => void
  onReveal?: (seat: string) => void
  revealDisabled?: boolean
  heroTurn: boolean
  actionLine?: ReactNode
  presentation?: {
    focus?: Action
    thinking?: { seatId: string; actor: string }
    step: PlaybackStep
    showHands: boolean
    returnsToDecision?: boolean
    folded?: boolean
    result?: HandResult | null
    onSkip: () => void
  }
}) {
  const feltRef = useRef<HTMLDivElement>(null)
  const potRef = useRef<HTMLDivElement>(null)
  const focus = presentation?.focus
  const thinking = presentation?.thinking
  const step = presentation?.step
  const runout = step?.kind === 'deal'
  const showdown = step?.kind === 'showdown' ? presentation?.result : null
  const award = step?.kind === 'award' ? presentation?.result : null
  const refunds = step?.kind === 'refund' ? step.refunds : []
  const winners = (award ?? table.result)?.winners ?? []
  const ranks = new Map((showdown?.hands ?? award?.hands ?? table.result?.hands)?.map(hand => [hand.seat_id, hand.rank]))
  const contenders = presentation?.showHands && !award
    ? table.seats.filter(seat => !seat.isFolded && seat.cards?.length === 2) : []
  const centeredShowdown = contenders.length === 2
  const awardPots = award
    ? award.side_pots?.length ? award.side_pots : [{ name: '主池', amount: award.pot, winners }]
    : []
  const stagedSeats = new Set(refunds.map(refund => refund.seat_id))
  if (focus?.seat_id) stagedSeats.add(focus.seat_id)
  if (thinking) stagedSeats.add(thinking.seatId)
  const flightSeats = award ? table.seats.filter(seat => seatIsWinner(seat, winners)).map(seat => seat.id)
    : thinking || focus?.action === '弃牌' || focus?.action === '过牌' ? []
    : [...stagedSeats]

  useLayoutEffect(() => {
    const felt = feltRef.current
    const pot = potRef.current
    if (!step || !felt || !pot || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const tokens = [...felt.querySelectorAll<HTMLElement>('[data-flight-seat]')]
    if (!tokens.length) return

    const bounds = felt.getBoundingClientRect()
    const potBounds = pot.getBoundingClientRect()
    const seats = new Map([...felt.querySelectorAll<HTMLElement>('[data-seat]')].map(seat => [seat.dataset.seat, seat]))
    const offset = (box: DOMRect) => `translate(${box.left + box.width / 2 - bounds.left - 11}px, ${box.top + box.height / 2 - bounds.top - 11}px)`
    const animations = tokens.flatMap((token, index) => {
      const seat = seats.get(token.dataset.flightSeat)
      if (!seat || !token.animate || !seat.offsetWidth) return []
      const seatBounds = seat.getBoundingClientRect()
      const outgoing = step.kind !== 'action'
      const [from, to] = outgoing ? [potBounds, seatBounds] : [seatBounds, potBounds]
      return [token.animate([
        { transform: `${offset(from)} scale(.75)`, opacity: 1 },
        { transform: `${offset(to)} scale(1)`, opacity: 1, offset: .78 },
        { transform: `${offset(to)} scale(.8)`, opacity: 0 },
      ], {
        duration: step.kind === 'award' ? 380 : outgoing || focus?.all_in ? 315 : 240,
        delay: Math.min(index * 26, 130),
        easing: 'cubic-bezier(.16, 1, .3, 1)',
      })]
    })
    return () => animations.forEach(animation => animation.cancel())
  }, [focus, step])

  const currentStreet = Math.max(0, table.community_cards.length - 2)
  const displayPot = table.terminal && table.result ? table.result.pot : table.pot
  const streetTotal = table.seats.reduce((total, seat) => total + seat.bet, 0)
  const waitingFor = table.seats.find(seat => seat.id === table.current_actor)
  const revealSeat = table.terminal && !presentation ? onReveal : undefined
  const canRevealMore = revealSeat && table.seats.some(seat => !seat.isHero && !seat.cards?.length)
  const streetActions = table.actions.filter(action => (action.street ?? table.street) === table.street)
  const latestBySeat = new Map(streetActions.map(action => [splitSeatName(action.actor).short, action]))
  const callerCost = heroTurn && !table.terminal
    ? table.legal_actions.find(action => action.type === 'call')?.amount
    : undefined
  const wager = heroTurn ? facingWager(table) : undefined
  const status = thinking ? `${thinking.actor} 思考中`
    : focus ? `${focus.actor} ${actionText(focus)}${focus.all_in ? ' · 全下' : ''}`
    : runout ? `发${step.street}`
    : showdown ? '摊牌'
    : refunds.length ? refunds.map(refund => `${refund.actor} 退回 ${chip(refund.amount)}`).join('，')
    : award ? `底池派彩给 ${winners.join('、')}`
    : table.terminal
    ? '本手已经结束'
    : heroTurn
      ? '轮到你行动'
      : waitingFor ? `等待 ${waitingFor.name.split(' · ')[0]} 行动` : ''

  return (
    <section className="table-stage" aria-label="牌桌">
      <div className="table-topline">
        <ol className="street-track" aria-label={`当前街道：${table.street}`}>
          {['翻牌前', '翻牌', '转牌', '河牌'].map((street, index) => (
            <li key={street} aria-current={currentStreet === index ? 'step' : undefined}>{street}</li>
          ))}
        </ol>
        <span className="classic-seat">你 · {positionLabel(table.seats.find(s=>s.isHero)?.position)}</span>
        {presentation
          ? <div className={presentation.folded ? 'fold-watch' : undefined}>
              <span className="classic-actor">{focus ? actionLabel(table, focus) : status}</span>
              <button className="table-skip" type="button" onClick={presentation.onSkip}>{presentation.folded ? '返回结算' : '跳过动画'}</button>
            </div>
          : (
            <span className={`turn-flag ${heroTurn ? 'turn-flag--you' : ''}`}>
              {pendingStatus ?? (table.terminal ? '本手结束' : heroTurn ? '轮到你' : '等待中')}
              {canRevealMore && <span className="table-reveal-tip">点头像看底牌</span>}
            </span>
          )}
      </div>

      <div
        className="felt"
        ref={feltRef}
        data-seats={table.seats.length}
        data-fixed-seats={Boolean(table.table_style) || undefined}
        data-turn={presentation ? 'playback' : heroTurn ? 'hero' : table.terminal ? 'terminal' : 'waiting'}
        data-playback={step?.kind}
        data-returns-to-decision={presentation?.returnsToDecision || undefined}
      >

        <span className="felt__ring" aria-hidden="true" />

        {table.seats.map((seat, index) => (
          <Seat
            key={seat.id}
            seat={seat}
            onNote={onNote && !seat.isHero ? () => onNote(seat.id) : undefined}
            onReveal={!seat.isHero ? revealSeat : undefined}
            revealDisabled={revealDisabled}
            hasNote={Boolean(table.study?.notes[seat.id])}
            lastMove={latestBySeat.get(splitSeatName(seat.name).short)}
            setsPrice={seat.id === wager?.seat.id}
            playbackFocus={stagedSeats.has(seat.id)}
            showdownRank={centeredShowdown ? undefined : ranks.get(seat.id)}
            showCards={!centeredShowdown}
            heroCards={table.hero_cards}
            winner={seatIsWinner(seat, winners)}
            {...seatPosition(index, table.seats.length)}
          />
        ))}

        <div className="board" role="group" aria-label="公共牌与底池">
          <div className="board__prices">
            <div className="pot" ref={potRef}>
              <span className="pot__label">{table.terminal || award ? '结算总池' : '当前总池'}</span>
              <strong className="pot__value">{chip(displayPot)}</strong>
            </div>
            {!!callerCost && !(heroTurn && table.table_style) && (
              <div className="pot pot--call">
                <span className="pot__label">需跟</span>
                <strong className="pot__value">{chip(callerCost)}</strong>
              </div>
            )}
          </div>
          {!table.terminal && !award && (
            <p className="board__pot-breakdown">中央已收 {chip(displayPot - streetTotal)} · 本街已投 {chip(streetTotal)}</p>
          )}
          <div className="board__cards">
            {[0, 1, 2, 3, 4].map(index => (
              <span
                key={index}
                className={`board__card${runout && index >= revealStart(step.street) && table.community_cards[index] ? ' is-dealt' : ''}`}
              >
                <PlayingCard value={table.community_cards[index]} slot={!table.community_cards[index]} size="lg" />
              </span>
            ))}
          </div>
          {focus && (
            <div className={`board__moment${focus.all_in ? ' is-all-in' : ''}`} aria-label="当前展示动作">
              <strong>{focus.actor}</strong>
              <b>{actionText(focus)}{focus.all_in ? ' · 全下' : ''}</b>
            </div>
          )}
          {thinking && (
            <div className="board__moment is-thinking" aria-label="对手思考中">
              <strong>{thinking.actor}</strong>
              <span>思考中</span>
              <i aria-hidden="true" />
            </div>
          )}
          {(showdown || runout) && (
            <div className="board__showdown" aria-label={runout ? '逐街发牌' : '摊牌对照'}>
              {centeredShowdown && (
                <div className="board__hands">
                  {contenders.map(seat => (
                    <div key={seat.id} className="board__hand">
                      <span><strong>{splitSeatName(seat.name).short}</strong>{ranks.get(seat.id)}</span>
                      <div>{seat.cards?.map(card => <PlayingCard key={card} value={card} size="sm" />)}</div>
                    </div>
                  ))}
                </div>
              )}
              <div className="board__moment">
                <strong>{runout ? `发${step.street}` : '摊牌'}</strong>
                {showdown?.kicker && <b>{showdown.kicker}</b>}
              </div>
            </div>
          )}
          {refunds.length > 0 && (
            <div className="board__transfer board__transfer--refund" aria-label="退回未匹配筹码">
              <strong>退回未匹配筹码</strong>
              <ul>{refunds.map(refund => (
                <li key={refund.seat_id}><span>{refund.actor}</span><b>{chip(refund.amount)}</b></li>
              ))}</ul>
            </div>
          )}
          {award && (
            <div className="board__transfer board__transfer--award" aria-label="底池派彩">
              <strong>底池派彩</strong>
              <ul>{awardPots.slice(0, 2).map(pot => (
                <li key={pot.name}>
                  <span>{pot.name}</span><b>{chip(pot.amount)}</b><span>→ {pot.winners.join('、')}</span>
                </li>
              ))}</ul>
              {awardPots.length > 2 && <small>另有 {awardPots.length - 2} 个边池</small>}
            </div>
          )}
          {wager && !(heroTurn && table.table_style) && (
            <div className="board__pressure" aria-label="本街最新下注或加注">
              <span className="board__opponent">
                {wager.seat.position && <b className="position-mark">{wager.seat.position}</b>}
                <strong>{splitSeatName(wager.seat.name).short}</strong>
                <span>{splitSeatName(wager.seat.name).role}</span>
              </span>
              <strong>{actionText(wager.action)}{wager.action.all_in ? ' · 全下' : ''}</strong>
            </div>
          )}
        </div>
        {flightSeats.map(id => <span key={id} className="playback-chip" data-flight-seat={id} aria-hidden="true" />)}
      </div>

      {actionLine && <div className="table-history">{actionLine}</div>}

      <p className="sr-only" aria-live="polite">{status}</p>
    </section>
  )
}
