import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { api } from '../api'
import { actionText, chip, label, positionNames } from '../format'
import type { CompareAction, ComparisonCase, ComparisonChoice, ComparisonFacts, ComparisonResult } from '../reviewComparison'
import type { Action } from '../types'
import { PlayingCard } from './PlayingCard'

const moves: Record<CompareAction, string> = { ...label, bet: '下注' }

export function SpotCards({ cards, board }: Pick<ComparisonCase, 'cards' | 'board'>) {
  return (
    <div className="comparison__cards">
      <div role="group" aria-label="你的底牌">
        <span>底牌</span>
        {cards.map(card => <PlayingCard key={card} value={card} size="sm" />)}
      </div>
      {board.length > 0 && (
        <div role="group" aria-label="此时的公共牌">
          <span>公共牌</span>
          {board.map(card => <PlayingCard key={card} value={card} size="sm" />)}
        </div>
      )}
    </div>
  )
}

export function PublicActions({ actions, showStreet = false }: { actions: Action[]; showStreet?: boolean }) {
  return (
    <ol className="comparison__actions">
      {actions.map((action, index) => (
        <li key={index}>
          <span>{showStreet ? `${action.street} · ` : ''}{action.position} {action.actor}</span>
          <strong>{actionText(action)}{action.all_in ? ' · 全下' : ''}</strong>
        </li>
      ))}
    </ol>
  )
}

function RevealedTable({ name, facts, choice }: {
  name: string; facts: ComparisonFacts; choice: ComparisonChoice
}) {
  return (
    <section className="comparison__table" aria-label={name}>
      <h4>{name} · {facts.style}</h4>
      <p className="comparison__choice"><strong>你选了{moves[choice.action]}</strong><br />{choice.reason}</p>
      <dl className="comparison__price">
        <div><dt>需补</dt><dd>{facts.call ? chip(facts.call) : '无需跟注'}</dd></div>
        <div><dt>跟后底池</dt><dd>{chip(facts.after_call)}</dd></div>
        <div><dt>跟注门槛</dt><dd>{facts.odds_pct === null ? '—' : `${facts.odds_pct}%`}</dd></div>
      </dl>
      <p className="comparison__queue">
        <strong>当前还待行动</strong>
        <span>{facts.behind.length ? facts.behind.map(p => `${p.position} ${p.name}`).join(' → ') : '队列里只剩你'}</span>
      </p>
      <details className="comparison__detail">
        <summary>逐对手剩余有效筹码</summary>
        <ul className="comparison__actions">
          {facts.effective.map(p => (
            <li key={p.seat}><span>{p.position} {p.name}</span><strong>{p.stack ? chip(p.stack) : '已全下'}</strong></li>
          ))}
        </ul>
      </details>
    </section>
  )
}

function PairExercise({ spot, onNext }: { spot: ComparisonCase; onNext?: () => void }) {
  const [first, setFirst] = useState<ComparisonChoice | null>(null)
  const [action, setAction] = useState<CompareAction | ''>('')
  const [reason, setReason] = useState('')
  const [result, setResult] = useState<ComparisonResult | null>(null)
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  const request = useRef<AbortController | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const group = useId()
  const scene = first ? spot.b : spot.a
  const stage = result ? 'revealed' : first ? 'b' : 'a'
  const current = scene.actions.filter(event => event.street === spot.street)
  const earlier = scene.actions.filter(event => event.street !== spot.street)

  useEffect(() => () => request.current?.abort(), [])
  useEffect(() => { heading.current?.focus() }, [stage])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!action || !reason.trim() || request.current) return
    const choice = { action, reason: reason.trim() }
    if (!first) {
      setFirst(choice)
      setAction('')
      setReason('')
      return
    }
    const controller = new AbortController()
    request.current = controller
    setPending(true)
    setFailed(false)
    try {
      setResult(await api.revealComparison(spot.id, first, choice, controller.signal))
    } catch {
      if (!controller.signal.aborted) setFailed(true)
    } finally {
      request.current = null
      if (!controller.signal.aborted) setPending(false)
    }
  }

  if (result) {
    const conditions = Object.entries(result.same_conditions)
    const same = conditions.filter(([, equal]) => equal).map(([name]) => name)
    const changed = conditions.filter(([, equal]) => !equal).map(([name]) => name)
    const kept = result.choices.a.action === result.choices.b.action
    return (
      <div className="comparison__exercise">
        <h3 ref={heading} tabIndex={-1}>两桌对照</h3>
        <SpotCards cards={spot.cards} board={spot.board} />
        <p>两桌底牌、位置、公共牌与入池松紧相同。{same.length ? `相同项还包括${same.join('、')}。` : ''}</p>
        {changed.length > 0 && <p>同时变化的条件有{changed.join('、')}。</p>}
        <p className="comparison__note">跟后底池只加上你的跟注。若你加注，已经行动的对手也可能再次回应。</p>
        <div className="comparison__tables">
          <RevealedTable name="甲桌" facts={result.a} choice={result.choices.a} />
          <RevealedTable name="乙桌" facts={result.b} choice={result.choices.b} />
        </div>
        <p>{kept ? '你维持了原选择。哪条公开信息支持你坚持？' : '你改变了选择。哪项条件对你影响最大？'}</p>
        {onNext && <button className="btn" type="button" onClick={onNext}>下一题</button>}
      </div>
    )
  }

  return (
    <form className="comparison__exercise" onSubmit={submit}>
      <h3 ref={heading} tabIndex={-1}>{first ? '乙桌' : '甲桌'} <span>{first ? '第 2 步，共 2 步' : '第 1 步，共 2 步'}</span></h3>
      <p>{spot.street} · {spot.position} {positionNames[spot.position] ?? ''} · {scene.opponents.length + 1} 人仍在争池</p>
      <SpotCards cards={spot.cards} board={spot.board} />
      <p className="comparison__stack">底池 {chip(scene.pot)} · 本街已投 {chip(scene.put_in)} · 你还剩 {chip(scene.stack)}</p>
      {current.length ? <PublicActions actions={current} /> : <p>这轮轮到你先行动。</p>}
      <div className="comparison__references">
        {earlier.length > 0 && <details className="comparison__detail">
          <summary>此前的公开行动</summary>
          <PublicActions actions={earlier} showStreet />
        </details>}
        <details className="comparison__detail">
          <summary>仍在争池的对手及筹码</summary>
          <ul className="comparison__actions">
            {scene.opponents.map(p => (
              <li key={p.seat}><span>{p.position} {p.name}</span><strong>{p.stack ? chip(p.stack) : '已全下'}</strong></li>
            ))}
          </ul>
        </details>
      </div>
      <fieldset className="comparison__options" disabled={pending}>
        <legend>你会怎么打？</legend>
        {scene.legal_actions.map(move => (
          <label key={move}>
            <input type="radio" name={group} checked={action === move} onChange={() => setAction(move)} />
            {moves[move]}
          </label>
        ))}
      </fieldset>
      <label className="comparison__reason">
        写下一个决定因素
        <textarea value={reason} onChange={event => setReason(event.target.value)} maxLength={240} rows={2} disabled={pending} />
      </label>
      {failed && <p className="comparison__error" role="alert">暂时无法揭晓。你的选择还在，可以再试一次。</p>}
      <button type="submit" className="btn btn--primary" disabled={!action || !reason.trim() || pending}>
        {pending ? '正在核对…' : first ? '提交乙桌并揭晓' : '提交甲桌，继续乙桌'}
      </button>
    </form>
  )
}

export function ReviewComparison() {
  const [started, setStarted] = useState(false)
  const [cases, setCases] = useState<ComparisonCase[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  const [selected, setSelected] = useState('')

  useEffect(() => {
    if (!started) return
    const controller = new AbortController()
    api.comparisons(controller.signal).then(spots => {
      setCases(spots)
      setSelected(spots.find(spot => spot.group === 'new')?.id ?? spots[0]?.id ?? '')
    }).catch(() => { if (!controller.signal.aborted) setFailed(true) })
    return () => controller.abort()
  }, [started, retry])

  const active = cases?.find(spot => spot.id === selected)
  const group = cases?.filter(spot => spot.group === active?.group) ?? []
  const next = active && group[group.indexOf(active) + 1]
  return (
    <details className="panel comparison" onToggle={event => { if (event.currentTarget.open) setStarted(true) }}>
      <summary className="record__summary">换桌再想一次</summary>
      {started && (
        <div className="comparison__body">
          {!cases && !failed && <p role="status">正在读取题目…</p>}
          {failed && <div className="comparison__error" role="alert">
            <p>题目暂时没有加载成功。</p>
            <button className="btn" type="button" onClick={() => { setFailed(false); setRetry(value => value + 1) }}>重试</button>
          </div>}
          {cases && !active && <p>暂无可用题目。</p>}
          {cases && active && (
            <>
              <p className="comparison__note">两桌停在你行动之前。分别选择并写下理由，再揭晓条件。</p>
              <label className="comparison__pick">
                选择题目
                <select value={selected} onChange={event => setSelected(event.target.value)}>
                  {(['new', 'practice'] as const).map(category => (
                    <optgroup key={category} label={category === 'new' ? '新题' : '练习题'}>
                      {cases.filter(spot => spot.group === category).map((spot, index) => (
                        <option key={spot.id} value={spot.id}>{category === 'new' ? '新题' : '练习'} {index + 1} · {spot.street}</option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </label>
              <PairExercise key={active.id} spot={active} onNext={next ? () => setSelected(next.id) : undefined} />
            </>
          )}
        </div>
      )}
    </details>
  )
}
