import type { TableView } from '../types'
import { seatIsWinner, splitSeatName } from '../format'
import { PlayingCard } from './PlayingCard'

export function RevealedHands({ table }: { table: TableView }) {
  if (!table.terminal) return null
  const revealed = table.seats.filter(seat => seat.cards?.length === 2)
  if (revealed.length === 0) return null
  const winners = table.result?.winners ?? []
  const folded = table.review_cards_revealed ? revealed.filter(seat => !seat.isHero && seat.isFolded) : []
  const renderSeat = (seat: typeof revealed[number]) => {
    const { short, role } = splitSeatName(seat.name)
    const winner = seatIsWinner(seat, winners)
    return (
      <article key={seat.id} aria-label={`${seat.name}的底牌`} className={[
        'reveal__item', seat.isHero ? 'is-hero' : '', winner ? 'is-winner' : '', seat.isFolded ? 'is-folded' : '',
      ].filter(Boolean).join(' ')}>
        <div className="reveal__id">
          <strong>{short}</strong>
          <span>{seat.isHero ? '你的手牌' : role}</span>
        </div>
        <div className="reveal__cards">
          {seat.cards!.map((card, index) => <PlayingCard key={`${card}-${index}`} value={card} size="md" />)}
        </div>
        <span className="reveal__status">{seat.isFolded ? '已弃牌' : winner ? '赢得底池' : '摊牌'}</span>
      </article>
    )
  }

  return (
    <section className="reveal" aria-label="本手底牌复盘">
      <header className="section-head">
        <h2>本手底牌</h2>
        <p>对照行动线，看看他们用什么牌继续、加注或弃牌。</p>
      </header>
      <div className="reveal__grid">{revealed.filter(seat => !folded.includes(seat)).map(renderSeat)}</div>
      {folded.length > 0 && (
        <details className="reveal__folded">
          <summary>已弃牌对手的底牌（{folded.length}）</summary>
          <div className="reveal__grid">{folded.map(renderSeat)}</div>
        </details>
      )}
      {revealed.length < table.seats.length && (
        <p className="reveal__note">返回结算后，点对手头像可单独查看底牌。</p>
      )}
    </section>
  )
}
