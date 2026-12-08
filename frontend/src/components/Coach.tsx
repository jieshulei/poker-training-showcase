import { useEffect, useState } from 'react'
import type { ActionKind, TeachingAdvice } from '../types'
import { chip, label } from '../format'
import { DecisionFacts } from './DecisionFacts'
import { styleName } from './TableStylePicker'

export function Coach({ advice, suggested, locked, lockedReason, busy, confirmAllIn, onApply }: {
  advice: TeachingAdvice
  suggested: { type: ActionKind; amount?: number } | null
  locked: boolean
  lockedReason?: string
  busy: boolean
  confirmAllIn?: boolean
  onApply: () => void
}) {
  const [armed, setArmed] = useState(false)
  useEffect(() => { if (locked || !confirmAllIn) setArmed(false) }, [locked, confirmAllIn])

  if (advice.status === 'unavailable') {
    return (
      <section className="coach coach--quiet" aria-label="教学建议" aria-live="polite">
        <div className="coach__main">
          <span className="eyebrow">教练笔记</span>
          <h2>这次没有算出建议</h2>
          <p>{advice.message} 你仍然可以照常选择动作，继续这手。</p>
        </div>
      </section>
    )
  }

  const actionText = `${label[advice.primary_action]}${advice.primary_action === 'raise' && advice.raise_to != null
    ? `至 ${chip(advice.raise_to)}`
    : advice.primary_action === 'call' && advice.call_amount != null
      ? ` ${chip(advice.call_amount)}`
      : ''}`
  const disabled = locked || !suggested
  const disabledReason = locked
    ? (lockedReason ?? '上次行动结果尚未确认，重新读取牌桌后再使用建议。')
    : !suggested ? '这条建议与当前合法动作或金额不一致，请在行动区手动选择。' : undefined

  return (
    <section className="coach" aria-label="教学建议" aria-live="polite">
      <div className="coach__main">
        <span className="eyebrow">教练笔记 · 这一步怎么打</span>
        <h2>{advice.basis === 'river_borderline' ? '临界 · 倾向' : '建议'}{actionText}</h2>
        <p>{advice.reason ?? '先参考这个动作；展开可以看模型的依据。'}</p>
      </div>

      <div className="coach__act">
        <button
          type="button"
          className="btn btn--teach"
          disabled={disabled || busy}
          aria-busy={busy}
          onKeyDown={event => {
            if (event.repeat && event.key === 'Enter') event.preventDefault()
          }}
          onClick={() => {
            if (confirmAllIn && !armed) setArmed(true)
            else { setArmed(false); onApply() }
          }}
        >
          {busy ? '处理中…' : confirmAllIn && armed ? `确认按建议${actionText}（全下）` : `按建议${actionText}`}
        </button>
        {confirmAllIn && armed && <button type="button" className="btn" onClick={() => setArmed(false)}>取消确认</button>}
        <small>计入教学辅助，不计入独立决策样本。</small>
        {disabledReason && !busy && <p className="coach__warn">{disabledReason}</p>}
      </div>

      <details className="coach__details">
        <summary>查看依据</summary>
        {advice.public_facts && <DecisionFacts facts={advice.public_facts} />}
        {advice.table_style && <p className="coach__mix-note">范围假设从{styleName(advice.table_style)}的整体倾向出发，再按各座的公开行动调整。</p>}
        {advice.river_showdown && <p className="coach__mix-note">
          河牌按假设范围逐一计算 {advice.river_showdown.combinations} 种组合，胜 {advice.river_showdown.win_pct}%、
          平分 {advice.river_showdown.split_pct}%、负 {advice.river_showdown.lose_pct}%。
          当含平分的权益低于跟注门槛时，跟注的判断会改变。
        </p>}
        <p className="coach__mix-note">{advice.basis
          ? '这里是稳健机器人的参考动作分布。上方的跟注判断结合了本手价格和范围权益。'
          : '下面是模型选择各动作的倾向，不是这些动作的胜率。'}</p>
        <div className="coach__mix" aria-label={advice.basis ? '稳健机器人参考动作' : '动作倾向'}>
          {advice.action_mix.map(action => (
            <div key={action.type} className="mix">
              <span>{label[action.type]}</span>
              <b>{action.percentage}%</b>
              <i><em style={{ width: `${Math.max(2, action.percentage)}%` }} /></i>
            </div>
          ))}
        </div>
        <dl className="coach__metrics">
          <div><dt>范围权益</dt><dd>{advice.weighted_equity_pct != null ? `${advice.weighted_equity_pct}%` : '—'}</dd></div>
          <div><dt>{advice.river_showdown ? '范围内计算' : '抽样误差'}</dt><dd>
            {advice.river_showdown ? '逐组合' : advice.equity_ci_pct != null ? `± ${advice.equity_ci_pct}%` : '—'}
          </dd></div>
          <div><dt>跟注门槛</dt><dd>{advice.pot_odds_pct}%</dd></div>
          <div><dt>模型置信度</dt><dd>{advice.confidence}</dd></div>
        </dl>
        <ul className="coach__evidence">
          {advice.evidence.map(item => <li key={item}>{item}</li>)}
        </ul>
        <p className="coach__disclaimer">这是练习建议，不是唯一答案。{advice.disclaimer}</p>
      </details>
    </section>
  )
}
