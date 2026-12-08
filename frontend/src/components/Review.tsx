import type { HandReview, ReviewDecision } from '../types'
import { chip } from '../format'
import { DecisionFacts } from './DecisionFacts'
import { ReviewComparison } from './ReviewComparison'
import { RiverPractice } from './RiverPractice'

function actionText(decision: ReviewDecision) {
  if (!decision.amount) return decision.action
  return decision.action === '加注' ? `加注至 ${chip(decision.amount)}` : `${decision.action} ${chip(decision.amount)}`
}

export function Review({ review, limit = 2, comparison = false, onRecall }: {
  review: HandReview; limit?: number; comparison?: boolean; onRecall?: () => void
}) {
  return (
    <section className="review" aria-label="本手决策复盘">
      <header className="section-head">
        <h2>{review.title}</h2>
        <p>{review.note}</p>
      </header>

      {onRecall && <button className="btn review-recall" type="button" onClick={onRecall}>回看已记决定</button>}
      <RiverPractice />

      {review.decisions.length === 0
        ? <p className="review__empty">本手没有高优先级问题，继续保持当前节奏。</p>
        : (
          <ol className="review__list">
            {review.decisions.slice(0, limit).map((decision, position) => (
              <li key={`${decision.index}-${decision.street}`}>
                <article className="decision">
                  <header className="decision__head">
                    <span className="decision__n" aria-hidden="true">{String(position + 1).padStart(2, '0')}</span>
                    <div className="decision__id">
                      <strong>{decision.street} · {decision.position}</strong>
                      <span>你：{actionText(decision)}</span>
                    </div>
                    {decision.assisted && <span className="tag tag--teach">教学辅助</span>}
                    <span className="decision__price">底池 {chip(decision.pot)} · 需跟 {chip(decision.to_call)}</span>
                  </header>

                  {!!decision.attention.length && <p className="decision__take">{decision.attention[0]}</p>}
                  {decision.recommended && (
                    <p className="decision__rec">{decision.to_call > 0 ? '面对该价格的跟弃参考' : '过牌或主动下注参考'} · {decision.recommended}</p>
                  )}

                  <details className="decision__details">
                    <summary>查看数字与范围依据</summary>
                    <div className="decision__body">
                      {decision.public_facts && <DecisionFacts facts={decision.public_facts} />}
                      {decision.coach && <p className="decision__meta">{[
                        decision.coach.hint && '查看提示', decision.coach.answer && '查看答案', decision.coach.used && '使用建议',
                      ].filter(Boolean).join(' · ') || '独立决策'}</p>}
                      {decision.weighted_equity_pct != null && (
                        <div className="metrics">
                          <div><strong>范围权益 {decision.weighted_equity_pct}%</strong><span>{decision.river_showdown
                            ? `按范围枚举 ${decision.river_showdown.combinations} 种组合`
                            : `± ${decision.equity_ci_pct ?? '—'}% · ${decision.equity_samples ?? '—'} 次抽样`}</span></div>
                          <div><span>跟注门槛 {decision.pot_odds_pct}% · SPR {decision.spr ?? '—'}</span><strong>底池 {chip(decision.pot)} · 需跟 {chip(decision.to_call)}</strong></div>
                        </div>
                      )}
                      {decision.decision_ms != null && <p className="decision__meta">轮到你至出手（含播放） {(decision.decision_ms / 1000).toFixed(1)} 秒</p>}
                      {decision.blocker_reasons && decision.blocker_reasons.length > 0 && (
                        <p className="decision__meta">阻断牌：{decision.blocker_reasons.join('；')}</p>
                      )}
                      {decision.range_summaries && decision.range_summaries.length > 0 && (
                        <details className="ranges">
                          <summary>查看当时对手范围假设（{decision.range_summaries.length} 人）</summary>
                          <ul>
                            {decision.range_summaries.map(range => (
                              <li key={range.opponent}>
                                <div className="ranges__head"><strong>{range.opponent}</strong><span>有效组合约 {range.effective_combos}</span></div>
                                <p>{range.model_version === 'weighted-range-v2' ? '范围 V2' : '范围模型'} · {range.evidence_samples ?? range.public_actions} 个公开行动证据 · 置信度 {range.confidence}</p>
                                <p>{range.label}</p>
                                <p>主要牌类：{range.top_classes.join('、')}</p>
                                <p>价值/摊牌 {range.value_pct}% · 听牌 {range.draw_pct}% · 空气 {range.air_pct}%</p>
                              </li>
                            ))}
                          </ul>
                        </details>
                      )}
                    </div>
                  </details>
                </article>
              </li>
            ))}
          </ol>
        )}
      {comparison && <ReviewComparison />}
    </section>
  )
}
