import { useRef, useState, type ReactNode } from 'react'
import type { BetRefund, HandResult, Seat } from '../types'
import { chip, handNumber, seatIsWinner, splitSeatName } from '../format'

import { PlayingCard } from './PlayingCard'

export function Settlement({ result, seats = [], refunds = [], heroFolded, handId, busted, onNext, onWatchFold, pending, blocked = false, review, nextText }: {
  seats?: Seat[]
  result: HandResult
  refunds?: BetRefund[]
  heroFolded: boolean
  handId?: string
  busted: boolean
  onNext: () => void
  onWatchFold?: () => void
  pending: boolean
  blocked?: boolean
  review?: ReactNode
  nextText?: string
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [reviewOpen, setReviewOpen] = useState(false)
  const net = result.hero_net
  const netText = net > 0 ? `你净赢 ${chip(net)}` : net < 0 ? `你净亏 ${chip(-net)}` : '本手净变化 0 bb'
  const tone = net > 0 ? 'is-up' : net < 0 ? 'is-down' : 'is-flat'
  const reason = result.reason === 'showdown' ? '摊牌结算' : '弃牌结算'
  const number = handNumber(handId)
  const ranks = new Map(result.hands?.map(hand => [hand.seat_id, hand.rank]))
  for (const pot of result.side_pots ?? []) {
    for (const award of pot.awards ?? []) {
      if (award.hand) ranks.set(award.seat_id, award.hand.rank)
    }
  }

  return (<>
    <section className={`settlement settlement--${tone}`} aria-label="本手结算" aria-live="polite">
      <div className="settlement__main">
        <span className="eyebrow">{number ? `第 ${number} 手` : '本手'} · <span>{reason}</span></span>
        {heroFolded && <span className="settlement__foldtag">你已弃牌</span>}
        <strong className={`settlement__net ${tone}`}>{netText}</strong>
        <p className="settlement__facts">
          {result.winners.join('、')} 赢得底池 {chip(result.pot)}
        </p>
        {seats.some(seat => !seat.isHero && !seat.cards?.length) && (
          <p className="settlement__reveal-tip">点对手头像看底牌</p>
        )}
        <div className="settlement__winners">
          {seats.filter(seat => ranks.has(seat.id) && seat.cards?.length === 2 && seatIsWinner(seat, result.winners)).map(seat => (
            <div key={seat.id} className="settlement__winner" role="group" aria-label={`${seat.name}亮牌`}>
              <span>{splitSeatName(seat.name).short}</span><small>{ranks.get(seat.id)}</small>
            </div>
          ))}
        </div>
        {result.kicker && <p className="settlement__kicker">{result.kicker}</p>}
        {onWatchFold && (
          <button className="btn settlement__watch" type="button" disabled={pending || blocked} onClick={onWatchFold}>
            看弃牌后行动
          </button>
        )}
      </div>
      <div className="settlement__aside">
        <div className="settlement__buttons">
          {review && <button type="button" className="btn" aria-haspopup="dialog" aria-controls="hand-review"
            onClick={() => { dialog.current?.showModal(); setReviewOpen(true) }}>
            复盘这手
          </button>}
          <button type="button" className="btn btn--primary" onClick={onNext} disabled={pending || blocked}>
            {pending ? '处理中…' : nextText ?? (busted ? '补码并开始' : '下一手')}
          </button>
        </div>
      </div>
      {(Boolean(result.side_pots?.length) || result.contributions || refunds.length > 0) && (
          <details className="settlement__details">
            <summary>筹码明细与分池</summary>
            {result.side_pots && result.side_pots.length > 0 && (
              <ul className="settlement__payouts" aria-label="主池与边池结算">
                {result.side_pots.map((pot, index) => (
                  <li key={pot.name}>
                    <h3>{pot.name} <b>{chip(pot.amount)}</b>{pot.winners.length > 1 && <small>平分</small>}</h3>
                    {index > 0 && pot.eligible && pot.eligible.length > 0 && (
                      <p className="settlement__eligibility">
                        {pot.eligible.length === 1
                          ? `仅 ${pot.eligible[0]} 有资格，无需比牌`
                          : `有资格争夺 ${pot.eligible.join('、')}`}
                      </p>
                    )}
                    {pot.awards ? (
                      <ul aria-label={`${pot.name}实分`}>
                        {pot.awards.map(award => (
                          <li key={award.seat_id} className="settlement__award">
                            <div><strong>{award.actor}</strong> <span>实分 {chip(award.amount)}</span>
                              {award.odd_chip && <small>含 1 筹码零头</small>}
                            </div>
                            {award.hand && (
                              <div className="settlement__best" role="group" aria-label={`${award.actor}最佳五张`}>
                                <span>{award.hand.rank}{award.hand.board_plays && ' · 公共牌打满'}</span>
                                <div>{award.hand.cards.map(card => <PlayingCard key={card} value={card} size="sm" />)}</div>
                              </div>
                            )}
                          </li>
                        ))}
                      </ul>
                    ) : <p>{pot.winners.join('、')}</p>}
                  </li>
                ))}
              </ul>
            )}
            {result.reason === 'fold' && <p>其余玩家弃牌，按弃牌结算。</p>}
            {result.contributions && (
              <table className="settlement__ledger">
                <caption>本手投入（含盲注）</caption>
                <thead><tr><th scope="col">玩家</th><th scope="col">原投入</th><th scope="col">退回</th><th scope="col">计入池</th></tr></thead>
                <tbody>{result.contributions.map(entry => (
                  <tr key={entry.seat_id}>
                    <th scope="row">{entry.actor} <small>{entry.position}{entry.folded && ' · 弃牌'}</small></th>
                    <td>{chip(entry.put_in)}</td><td>{chip(entry.returned)}</td><td>{chip(entry.net)}</td>
                  </tr>
                ))}</tbody>
                <tfoot><tr><th scope="row">合计</th>
                  <td>{chip(result.contributions.reduce((total, entry) => total + entry.put_in, 0))}</td>
                  <td>{chip(result.contributions.reduce((total, entry) => total + entry.returned, 0))}</td>
                  <td>{chip(result.pot)}</td>
                </tr></tfoot>
              </table>
            )}
            {refunds.length > 0 && (
              <ul className="settlement__refunds" aria-label="未匹配筹码退回">
                {refunds.map(refund => (
                  <li key={`${refund.seat_id}-${refund.after_action}-${refund.street}`}>
                    <strong>{refund.actor} · {refund.street}</strong>
                    <span>本街原投入 {chip(refund.matched + refund.amount)}</span>
                    <span>匹配 {chip(refund.matched)}</span>
                    <b>退回 {chip(refund.amount)}</b>
                  </li>
                ))}
              </ul>
            )}
          </details>
      )}
    </section>
    {review && <dialog id="hand-review" className="hand-review" ref={dialog} aria-labelledby="hand-review-title"
      onClose={() => setReviewOpen(false)}>
      <header className="hand-review__head">
        <h2 id="hand-review-title">本手复盘</h2>
        <button type="button" className="btn" onClick={() => dialog.current?.close()}>返回结算</button>
      </header>
      {reviewOpen && <div className="hand-review__body">{review}</div>}
    </dialog>}
  </>)
}
