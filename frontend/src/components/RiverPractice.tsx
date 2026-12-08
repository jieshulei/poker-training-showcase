import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { api } from '../api'
import { chip, label } from '../format'
import type { RiverCase, RiverChoice, RiverFacts, RiverFeedback } from '../reviewComparison'
import { PublicActions, SpotCards } from './ReviewComparison'

const observationKey = 'poker.river-practice.observation'

function previousObservation() {
  try { return localStorage.getItem(observationKey) ?? '' } catch { return '' }
}

function RiverQuestion({ title, spot, submitLabel, pending, failed, onSubmit }: {
  title: string; spot: RiverCase; submitLabel: string; pending: boolean; failed: boolean;
  onSubmit: (choice: RiverChoice) => void;
}) {
  const [action, setAction] = useState<RiverChoice['action'] | ''>('')
  const [reason, setReason] = useState('')
  const group = useId()
  const heading = useRef<HTMLHeadingElement>(null)
  const current = spot.actions.filter(action => action.street === '河牌')
  const earlier = spot.actions.filter(action => action.street !== '河牌')
  useEffect(() => { heading.current?.focus() }, [])

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (action && reason.trim() && !pending) onSubmit({ action, reason: reason.trim() })
  }

  return <form className="comparison__exercise" onSubmit={submit}>
    <h3 ref={heading} tabIndex={-1}>{title}</h3>
    <p>河牌 · {spot.position} · {spot.opponents.length + 1} 人争池</p>
    <SpotCards cards={spot.cards} board={spot.board} />
    <p className="comparison__stack">下注前底池 {chip(spot.before_bet)} · 你需补 {chip(spot.call)}</p>
    <p>你之后待行动：{spot.behind.length ? spot.behind.join('、') : '无人'}</p>
    <PublicActions actions={current} />
    <details className="comparison__detail">
      <summary>看前面三街的公开行动</summary>
      <PublicActions actions={earlier} showStreet />
    </details>
    <details className="comparison__detail">
      <summary>查看各家剩余筹码</summary>
      <ul className="comparison__actions">
        <li><span>你 · {spot.position}</span><strong>{chip(spot.stack)}</strong></li>
        {spot.opponents.map(other => <li key={other.position}><span>{other.position}</span>
          <strong>{chip(other.stack)}{other.bet > 0 && ` · 本街已投 ${chip(other.bet)}`}</strong></li>)}
      </ul>
    </details>
    <fieldset className="comparison__options" disabled={pending}>
      <legend>本题只比较跟注和弃牌</legend>
      {(['call', 'fold'] as const).map(option => <label key={option}>
        <input type="radio" name={group} checked={action === option} onChange={() => setAction(option)} />{label[option]}
      </label>)}
    </fieldset>
    <label className="comparison__reason">哪条信息最影响你的选择？
      <textarea value={reason} onChange={event => setReason(event.target.value)} maxLength={240} rows={2} disabled={pending} />
    </label>
    {failed && <p className="comparison__error" role="alert">暂时无法核对，选择和理由已保留，可以再试一次。</p>}
    <button className="btn btn--primary" type="submit" disabled={!action || !reason.trim() || pending}>
      {pending ? '正在核对…' : submitLabel}
    </button>
  </form>
}

function PriceFeedback({ name, spot, facts, choice }: {
  name: string; spot: RiverCase; facts: RiverFacts; choice: RiverChoice;
}) {
  return <section className="comparison__table" aria-label={name}>
    <h4>{name}</h4>
    <p className="comparison__choice"><strong>你选了{label[choice.action]}</strong><br />{choice.reason}</p>
    <dl className="comparison__price">
      <div><dt>需补</dt><dd>{chip(spot.call)}</dd></div>
      <div><dt>只计当前筹码的跟后底池</dt><dd>{chip(facts.direct_pot)}</dd></div>
      <div><dt>按此底池算的门槛</dt><dd>{facts.direct_pct}%</dd></div>
    </dl>
    <p className="comparison__queue"><strong>你之后仍可行动</strong><span>{spot.behind.join('、') || '无人'}</span></p>
    {spot.behind.length > 0 && <details className="comparison__detail">
      <summary>如果身后都跟，能争哪些筹码？</summary>
      <ul className="comparison__actions">{facts.projected_pots.map((pot, index) => <li key={index}>
        <span>{index === 0 ? '主池' : `边池 ${index}`} · {pot.eligible.map(p => p === spot.position ? '你' : p).join('、')}</span>
        <strong>{chip(pot.amount)}</strong>
      </li>)}</ul>
    </details>}
    <div className="river-coach">
      <strong>这手该看什么</strong>
      <p>{facts.coach.line}</p>
      <ul><li>{facts.coach.wider}</li><li>{facts.coach.narrower}</li></ul>
      <p>{facts.coach.check}</p>
    </div>
  </section>
}

export function RiverPractice() {
  const [started, setStarted] = useState(false)
  const [retry, setRetry] = useState(0)
  const [pair, setPair] = useState<{ a: RiverCase; b: RiverCase } | null>(null)
  const [first, setFirst] = useState<RiverChoice | null>(null)
  const [feedback, setFeedback] = useState<RiverFeedback | null>(null)
  const [transfer, setTransfer] = useState(false)
  const [final, setFinal] = useState<{ facts: RiverFacts; choice: RiverChoice } | null>(null)
  const [observation, setObservation] = useState(previousObservation)
  const [saved, setSaved] = useState(previousObservation)
  const [saveFailed, setSaveFailed] = useState(false)
  const [failed, setFailed] = useState(false)
  const [pending, setPending] = useState(false)
  const request = useRef<AbortController | null>(null)
  const resultHeading = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    if (!started) return
    const controller = new AbortController()
    api.riverPractice(controller.signal).then(setPair).catch(() => {
      if (!controller.signal.aborted) setFailed(true)
    })
    return () => controller.abort()
  }, [started, retry])
  useEffect(() => () => request.current?.abort(), [])
  useEffect(() => { resultHeading.current?.focus() }, [feedback, final])

  async function submit(choice: RiverChoice) {
    if (request.current) return
    if (!first) { setFirst(choice); return }
    const controller = new AbortController()
    request.current = controller
    setPending(true)
    setFailed(false)
    try {
      if (transfer) setFinal(await api.riverTransfer(choice, controller.signal))
      else setFeedback(await api.riverFeedback(first, choice, controller.signal))
    } catch {
      if (!controller.signal.aborted) setFailed(true)
    } finally {
      request.current = null
      if (!controller.signal.aborted) setPending(false)
    }
  }

  function saveObservation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const note = observation.trim()
    if (!note) return
    try {
      localStorage.setItem(observationKey, note)
      setSaved(note)
      setSaveFailed(false)
    } catch { setSaveFailed(true) }
  }

  return <details className="panel comparison" onToggle={event => { if (event.currentTarget.open) setStarted(true) }}>
    <summary className="record__summary">河牌大注练习</summary>
    {started && <div className="comparison__body">
      {saved && !final && <p className="comparison__choice">上次留下的观察：{saved}</p>}
      {!pair && (failed ? <div role="alert" className="comparison__error">
        <p>题目暂时没有加载成功。</p>
        <button className="btn" type="button" onClick={() => { setFailed(false); setRetry(value => value + 1) }}>重试</button>
      </div> : <p role="status">正在读取题目…</p>)}
      {pair && !feedback && <RiverQuestion key={first ? 'b' : 'a'} title={first ? '乙桌 · 第 2 手' : '甲桌 · 第 1 手'}
        spot={first ? pair.b : pair.a} submitLabel={first ? '提交乙桌并看对照' : '提交甲桌，继续乙桌'}
        pending={pending} failed={failed} onSubmit={choice => { void submit(choice) }} />}
      {pair && feedback && !transfer && <div className="comparison__exercise">
        <h3 ref={resultHeading} tabIndex={-1}>两桌对照</h3>
        <p>两桌只计当前筹码的门槛相同。底牌、公牌和前序行动各有不同。</p>
        <p className="comparison__note">门槛只是按当前筹码算的价格。对手范围和身后是否继续，会改变你的判断。</p>
        <div className="comparison__tables">
          <PriceFeedback name="甲桌" spot={pair.a} facts={feedback.a} choice={feedback.choices.a} />
          <PriceFeedback name="乙桌" spot={pair.b} facts={feedback.b} choice={feedback.choices.b} />
        </div>
        <button type="button" className="btn btn--primary" onClick={() => setTransfer(true)}>试一手新牌</button>
      </div>}
      {feedback && transfer && !final && <RiverQuestion title="新牌 · 第 3 手" spot={feedback.next_case}
        submitLabel="提交并看反馈" pending={pending} failed={failed} onSubmit={choice => { void submit(choice) }} />}
      {feedback && final && <div className="comparison__exercise">
        <h3 ref={resultHeading} tabIndex={-1}>新牌复盘</h3>
        <p className="comparison__note">对照你写下的理由，看看还需要哪条公开证据。两种选择都可以有条件地成立。</p>
        <PriceFeedback name="新牌" spot={feedback.next_case} facts={final.facts} choice={final.choice} />
        <form className="comparison__exercise" onSubmit={saveObservation}>
          <label className="comparison__reason">留一条下次上桌时想观察的事
            <textarea value={observation} onChange={event => { setObservation(event.target.value); setSaveFailed(false) }} rows={2} maxLength={160} />
          </label>
          <button className="btn" type="submit" disabled={!observation.trim() || observation.trim() === saved}>保存观察</button>
          {saveFailed && <p role="alert">这个浏览器暂时无法保存，观察仍保留在此页。</p>}
          {saved && saved === observation.trim() && <p role="status">已保存在当前浏览器。</p>}
        </form>
      </div>}
    </div>}
  </details>
}
