import { chip } from '../format'
import type { DecisionFacts as Facts } from '../types'

export function DecisionFacts({ facts }: { facts: Facts }) {
  return (
    <div className="decision-facts">
      <strong>牌桌上的事实</strong>
      <p>{facts.to_call
        ? `需跟 ${chip(facts.to_call)} · 跟注后可争 ${chip(facts.winnable_pot)} · 门槛 ${facts.pot_odds_pct}%`
        : `当前可争 ${chip(facts.winnable_pot)} · 无需跟注`}</p>
      <p>{facts.behind.length ? `本轮在你之后行动：${facts.behind.join('、')}` : '当前队列里你是最后一位'}</p>
      <details>
        <summary>按对手查看剩余有效筹码</summary>
        <ul>
          {facts.opponents.map(other => (
            <li key={other.name}>{other.name} · {other.position} · {other.all_in ? '已全下' : chip(other.effective_stack)}</li>
          ))}
        </ul>
      </details>
    </div>
  )
}
