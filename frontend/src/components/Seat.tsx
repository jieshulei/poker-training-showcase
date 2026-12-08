import type { CSSProperties } from 'react'
import type { Action, Seat as SeatModel } from '../types'
import { actionText, chip, isAggressive, splitSeatName } from '../format'
import portraits from '../assets/table-regulars.png'
import { PlayingCard } from './PlayingCard'

const wagerTiers = [50, 100, 400, 1000, 3000, Infinity]

export function Seat({
  seat,
  lastMove,
  setsPrice = false,
  playbackFocus = false,
  showdownRank,
  showCards = true,
  heroCards,
  winner = false,
  style,
  mobileRim,
  onNote,
  hasNote,
  onReveal,
  revealDisabled = false,
}: {
  seat: SeatModel
  lastMove?: Action
  setsPrice?: boolean
  playbackFocus?: boolean
  showdownRank?: string
  showCards?: boolean
  heroCards?: string[]
  winner?: boolean
  style?: CSSProperties
  mobileRim?: 'far' | 'near'
  onNote?: () => void
  hasNote?: boolean
  onReveal?: (id: string) => void
  revealDisabled?: boolean
}) {
  const cards = seat.isHero ? (heroCards ?? seat.cards ?? []) : (seat.cards ?? [])
  const hasCards = cards.length === 2
  const revealed = showCards && hasCards
  const { short, role } = splitSeatName(seat.name)
  const portraitStyle = { backgroundImage: `url("${portraits}")` }
  const active = Boolean(seat.isActive)
  const allIn = !seat.isFolded && (lastMove?.all_in || seat.stack === 0)
  const allInAmount = allIn && !showdownRank && lastMove?.amount ? chip(lastMove.amount) : ''
  const move = seat.isFolded ? '已弃牌'
    : showdownRank ? showdownRank
      : allIn ? `全下${allInAmount ? ` ${allInAmount}` : ''}`
      : lastMove ? actionText(lastMove) : ''
  const wager = seat.bet > 0 ? chip(seat.bet) : ''
  const contribution = wager ? `本街已投 ${wager}` : ''
  const pricedWager = wager && setsPrice && lastMove && isAggressive(lastMove) && lastMove.amount === seat.bet
    ? lastMove.all_in ? '全下' : lastMove.action === '加注' ? '加注至' : '下注'
    : undefined
  const pileSize = wagerTiers.findIndex(limit => seat.bet <= limit) + 1
  const state = [
    seat.name,
    seat.position ?? '',
    `筹码 ${chip(seat.stack)}`,
    active ? '当前行动' : '',
    move,
    contribution,
    winner ? '赢得底池' : '',
    seat.isDealer ? '庄家' : '',
    seat.adaptation ?? '',
  ].filter(Boolean).join('，')

  return (
    <section
      className={[
        'seat',
        seat.isHero ? 'seat--hero' : '',
        active ? 'seat--active' : '',
        playbackFocus ? 'seat--moment' : '',
        setsPrice ? 'seat--sets-price' : '',
        seat.isFolded ? 'seat--folded' : '',
        wager ? 'seat--with-wager' : '',
        revealed ? 'seat--revealed' : '',
        winner ? 'seat--winner' : '',
      ].filter(Boolean).join(' ')}
      data-seat={seat.id}
      data-rim={mobileRim}
      data-priced-wager={Boolean(pricedWager) || undefined}
      style={style}
      aria-label={state}
    >
      <div className="seat__identity">
        {!seat.isHero && (onReveal ? (
          <button
            type="button"
            className="seat__portrait seat__reveal"
            style={portraitStyle}
            aria-label={hasCards ? `${short} 的底牌已公开` : `查看 ${short} 的底牌`}
            aria-disabled={revealDisabled || hasCards}
            data-revealed={hasCards || undefined}
            onClick={() => {
              if (!revealDisabled && !hasCards) onReveal(seat.id)
            }}
          />
        ) : <span className="seat__portrait" aria-hidden="true" style={portraitStyle} />)}
        <div className="seat__identity-text">
          <div className="seat__line">
            {onNote ? <button type="button" className="seat__name seat__note"
              aria-label={`${short}${hasNote ? '已有备注，编辑备注' : '写备注'}`} onClick={onNote}>
              {short}{hasNote && <span aria-hidden="true" className="seat__note-dot" />}
            </button> : <span className="seat__name">{short}</span>}
            {active && <span className="seat__live" title="当前行动" aria-hidden="true" />}
            {seat.isDealer && <span className="dealer" aria-label="庄家按钮">D</span>}
            {seat.position && <span className="seat__pos">{seat.position}</span>}
          </div>
          {role && (
            <div className="seat__meta">
              <span className="seat__role" title={seat.profile ?? role}>{role}</span>
              {seat.adaptation && !seat.isFolded && <span className="seat__adapt" title={seat.adaptation}>已调整</span>}
            </div>
          )}
        </div>
      </div>
      {winner && <span className="seat__win" aria-hidden="true">赢</span>}

      {revealed && (
        <div className="seat__cards">
          {cards.map((card, index) => <PlayingCard key={`${card}-${index}`} value={card} size="sm" />)}
        </div>
      )}

      <div className="seat__foot">
        <span className="seat__stack"><span>剩余</span> <strong>{chip(seat.stack)}</strong></span>
        {move && <span
          className={`seat__bet${allIn ? ' is-all-in' : lastMove && isAggressive(lastMove) ? ' is-aggressive' : ''}`}
        >
          {allInAmount
            ? <>全下<span className="seat__bet-amount"> {allInAmount}</span></>
            : move}
        </span>}
        {wager && (
          <span className="seat__wager" title={contribution} aria-hidden="true">
            <span className="seat__chips" data-size={pileSize} style={{ '--chip-count': pileSize } as CSSProperties}>
              {Array.from({ length: pileSize }, (_, index) => (
                <i key={index} className="seat__chip" style={{ '--chip-level': index } as CSSProperties} />
              ))}
            </span>
            {seat.isHero && <span className="seat__wager-owner">你已投</span>}
            <span>{pricedWager && <span className="seat__wager-verb">{pricedWager} </span>}{wager}</span>
          </span>
        )}
      </div>
    </section>
  )
}
