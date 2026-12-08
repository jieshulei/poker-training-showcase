import { useEffect, useRef, useState } from 'react'
import type { ActionKind, LegalAction, Seat } from '../types'
import { chip, label, parseBbInput, positionNames } from '../format'
import { PlayingCard } from './PlayingCard'

const TOUCH_OR_NARROW_QUERY = '(max-width: 899px), (pointer: coarse)'
const percent = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 })

const PRESETS = [
  { label: '1/3 池', fraction: 1 / 3 },
  { label: '1/2 池', fraction: 1 / 2 },
  { label: '2/3 池', fraction: 2 / 3 },
  { label: '满池', fraction: 1 },
]

export function ActionBar({ actions, disabled, onAction, pot = 0, streetPutIn = 0, hero, heroCards, playersToAct,
  priceSource, behindPositions, opening, preflop, currentPrice, priceCallers, onMark, marked,
  suspended = false, onOpenRecall }: {
  actions: LegalAction[]
  disabled: boolean
  onAction: (type: ActionKind, amount?: number) => void
  pot?: number
  streetPutIn?: number
  hero?: Seat
  heroCards?: string[]
  playersToAct?: number | null
  priceSource?: string
  behindPositions?: string[] | null
  opening?: 'small' | 'medium' | 'large'
  preflop?: boolean
  currentPrice?: number
  priceCallers?: string[] | null
  onMark?: () => void
  marked?: boolean
  suspended?: boolean
  onOpenRecall?: () => void
}) {
  const [raise, setRaise] = useState('')
  const [badInput, setBadInput] = useState(false)
  const [sheet, setSheet] = useState(false)
  const [details, setDetails] = useState(false)
  const deckRef = useRef<HTMLElement>(null)
  const toggleRef = useRef<HTMLButtonElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const find = (type: ActionKind) => actions.find(action => action.type === type)
  const basic = (['fold', 'check', 'call'] as ActionKind[]).map(find).filter(Boolean) as LegalAction[]
  const raiseAction = find('raise')
  const opensBetting = raiseAction?.opens_betting ?? false
  const sizingVerb = opensBetting ? '下注' : '加注'
  const targetLabel = opensBetting ? '下注额' : '加注至'
  const callAction = find('call')
  const min = raiseAction?.min ?? 0
  const max = raiseAction?.max ?? Infinity
  const amount = raise === '' ? min : (parseBbInput(raise) ?? Number.NaN)
  const validRaise = !badInput && Number.isSafeInteger(amount) && amount >= min && amount <= max
  const shownAmount = Number.isFinite(amount) ? amount : min
  const toCall = callAction?.amount ?? 0
  const potAfterCall = pot + toCall
  const callThreshold = toCall > 0 && pot > 0 && !callAction?.all_in
    ? percent.format(toCall / potAfterCall)
    : null
  const investing = shownAmount - streetPutIn
  const isShove = raiseAction?.all_in && shownAmount === max
  const choose = (value: number) => { setRaise(String(value / 100)); setBadInput(false) }
  const close = () => { setRaise(''); setBadInput(false); setSheet(false); toggleRef.current?.focus() }
  const openSizes = { small: [2, 2.5, 3, 4], medium: [4, 4.5, 5, 6], large: [10, 12, 15, 20] }
  const candidates = preflop
    ? currentPrice && currentPrice > 100
      ? [2, 2.5, 3, 4].map(multiplier => ({ label: `${multiplier}×`, value: Math.round(currentPrice * multiplier / 50) * 50 }))
      : openSizes[opening ?? 'medium'].map(bb => ({ label: chip(bb * 100), value: bb * 100 }))
    : PRESETS.map(preset => ({ label: preset.label, value: Math.round((streetPutIn + toCall + preset.fraction * potAfterCall) / 100) * 100 }))
  const presets = candidates.filter((preset, index) => preset.value >= min && preset.value <= max
    && (!raiseAction?.all_in || preset.value !== max)
    && candidates.findIndex(candidate => candidate.value === preset.value) === index)

  useEffect(() => {
    setBadInput(false)
    if (!raiseAction) { setRaise(''); setSheet(false); return }
    setRaise(previous => {
      if (previous === '') return ''
      const value = parseBbInput(previous)
      if (value == null) return previous
      return String(Math.min(max, Math.max(min, value)) / 100)
    })
  }, [min, max, Boolean(raiseAction)])

  useEffect(() => {
    if (disabled && !suspended) { setSheet(false); setRaise(''); setBadInput(false) }
  }, [disabled, suspended])

  useEffect(() => {
    if (!sheet || suspended) return
    if (window.innerWidth >= 900) deckRef.current?.scrollIntoView?.({ block: 'nearest' })
    if (!window.matchMedia?.(TOUCH_OR_NARROW_QUERY).matches) {
      inputRef.current?.focus({ preventScroll: true })
      inputRef.current?.select()
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        close()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [sheet, suspended])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (disabled || suspended || sheet || event.repeat || event.isComposing) return
      const element = document.activeElement as HTMLElement | null
      const tag = element?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || element?.isContentEditable) return
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
      const key = event.key.toLowerCase()

      if (key === 'f' && find('fold')) {
        event.preventDefault()
        onAction('fold')
      } else if (key === 'c') {
        const target = find('check') ?? find('call')
        if (target) { event.preventDefault(); onAction(target.type, target.amount) }
      } else if (key === 'r' && raiseAction) {
        event.preventDefault()
        setSheet(true)
      } else if (key === 'a' && raiseAction?.all_in && raiseAction.max != null) {
        event.preventDefault()
        choose(raiseAction.max)
        setSheet(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [actions, disabled, suspended, sheet, onAction, raiseAction])

  const nudge = (delta: number) => {
    const current = raise === '' || !Number.isFinite(Number(raise)) ? min / 100 : Number(raise)
    const next = Math.min(max, Math.max(min, Math.round((current + delta) * 100)))
    setRaise(String(next / 100))
    setBadInput(false)
  }

  const basicText = (action: LegalAction) => {
    if (action.type === 'call') return `${action.all_in ? '跟注全下' : '跟注'} ${chip(action.amount ?? 0)}`
    return label[action.type]
  }

  return (
    <section className="actionbar" aria-label="你的行动" data-open={sheet && !suspended} data-details={details} hidden={suspended} ref={deckRef}>
      <div className="actionbar__hero">
        <span className="eyebrow">你的手牌</span>
        <div className="actionbar__cards">
          {(heroCards ?? []).map((card, index) => <PlayingCard key={`${card}-${index}`} value={card} size="sm" />)}
        </div>
        {hero && <div className="actionbar__identity">
          {hero.position && <span className="position-mark actionbar__hero-position">{hero.position}</span>}
          <span className="actionbar__stack">筹码 {chip(hero.stack)}</span>
        </div>}
      </div>
      <button type="button" className="actionbar__details-toggle" aria-expanded={details} aria-controls="actionbar-details"
        disabled={disabled} onClick={() => setDetails(value => !value)}>决策详情</button>

      <div className="actionbar__main">
        <div className="actionbar__head">
          <div className="actionbar__basic">
            {basic.map(action => (
              <button
                key={action.type}
                type="button"
                className={`btn ${action.type === 'fold' ? 'btn--fold' : 'btn--call'}`}
                disabled={disabled}
                title={action.type === 'fold' ? '弃牌（F）' : `${basicText(action)}（C）`}
                onClick={() => onAction(action.type, action.amount)}
              >
                {basicText(action)}
              </button>
            ))}
            {raiseAction && (
              <button
                type="button"
                className="btn btn--call toggle"
                disabled={disabled}
                ref={toggleRef}
                aria-expanded={sheet}
                aria-controls="raise-panel"
                title={`选择${sizingVerb}金额（R）`}
                onClick={() => { if (sheet) close(); else setSheet(true) }}
              >
                {sizingVerb}…
              </button>
            )}
          </div>
          <div className="actionbar__details" id="actionbar-details">
            <div className="actionbar__turn">
              <strong className="actionbar__position">
                {hero?.position ? <><span className="position-mark">{hero.position}</span>{positionNames[hero.position]}</> : '轮到你行动'}
              </strong>
              <span className="actionbar__behind">
                {playersToAct === 0 ? (callAction ? '跟注后无人待行动' : '过牌后无人待行动') : playersToAct != null
                  ? `${callAction ? '跟后' : '过牌后'}待行动 ${behindPositions?.length ? behindPositions.join('、') : `${playersToAct} 人`}`
                  : '待行动顺序未提供'}
              </span>
            </div>
            <div className={`actionbar__price${callAction ? '' : ' is-check'}`}>
              {callAction && priceSource && <span>{priceSource}</span>}
              <strong>{callAction ? `需补 ${chip(toCall)}` : '可过牌'}</strong>
              {callThreshold && <span className="actionbar__odds" title="本次跟注 ÷（当前总池 + 本次跟注），未计后续下注和分池">底池跟注门槛 {callThreshold}</span>}
              {!!priceCallers?.length && <span>本价已跟 {priceCallers.length} 人</span>}
            </div>
            {onMark && <button type="button" className="actionbar__mark" disabled={disabled || marked} onClick={onMark}>
              {marked ? '已记下这个决定' : '记下这个决定'}
            </button>}
          </div>
        </div>

        {raiseAction && (
          <>
            {sheet && !suspended && <div className="raise-scrim" aria-hidden="true" onClick={close} />}
            <div hidden={!sheet} className="raise" id="raise-panel" role="group" aria-label={`${sizingVerb}尺度`}>
              <div className="raise__top">
                <span className="raise__caption">
                  {targetLabel}
                  <small>{chip(min)} – {chip(max)}</small>
                </span>
                <span id="raise-range" className="sr-only">合法{sizingVerb}范围 {chip(min)} 至 {chip(max)}，金额为本街累计总额。</span>
                <div className="stepper">
                  <button type="button" aria-label="减少 0.5 bb" disabled={disabled} onClick={() => nudge(-0.5)}>−</button>
                  <input
                    ref={inputRef}
                    id="raise-size"
                    aria-label={`${sizingVerb}尺度（bb）`}
                    aria-describedby="raise-range"
                    type="number"
                    inputMode="decimal"
                    min={min / 100}
                    max={max / 100}
                    step="0.01"
                    aria-invalid={!validRaise}
                    value={raise}
                    placeholder={String(min / 100)}
                    disabled={disabled}
                    onChange={event => { setRaise(event.target.value); setBadInput(event.target.validity.badInput) }}
                    onInput={event => setBadInput(event.currentTarget.validity.badInput)}
                    onKeyDown={event => {
                      if (event.key === 'Enter' && !event.repeat && !event.nativeEvent.isComposing && validRaise && !disabled && !event.currentTarget.validity.badInput) onAction('raise', amount)
                    }}
                  />
                  <button type="button" aria-label="增加 0.5 bb" disabled={disabled} onClick={() => nudge(0.5)}>+</button>
                  <span className="stepper__unit">bb</span>
                </div>

                {presets.length > 0 && <div className="presets" aria-label={`${sizingVerb}尺度预设`}>
                  {presets.map(({ label: text, value }) => (
                    <button key={value} type="button" className="preset" disabled={disabled}
                      aria-pressed={validRaise && amount === value} onClick={() => choose(value)}>
                      <span>{text}</span>
                      {text !== chip(value) && <b>{chip(value)}</b>}
                    </button>
                  ))}
                </div>}
                {raiseAction.all_in && raiseAction.max != null && (
                  <button type="button" className="btn btn--allin" title="选择全下（A）" disabled={disabled}
                    aria-pressed={Boolean(isShove)} onClick={() => choose(max)}>选全下 {chip(max)}</button>
                )}
                <div className="raise__notes">
                  {validRaise ? <dl className="raise__cost" aria-label={`本次${sizingVerb}明细`}>
                    <div><dt>本次再投</dt><dd>{chip(investing)}</dd></div>
                    {hero && <div><dt>行动后剩余</dt><dd>{chip(hero.stack - investing)}</dd></div>}
                  </dl> : <p role="status" className="raise__error">请输入 {chip(min)} 至 {chip(max)} 的金额，最多两位小数。</p>}
                  {callAction && playersToAct != null && <p className="raise__reply">先前跟注的对手可能需要再次回应</p>}
                  {onOpenRecall && <button type="button" className="btn raise__recall" onClick={onOpenRecall}
                    disabled={disabled}>回看已记决定</button>}
                </div>

                <button
                  type="button"
                  className="btn btn--primary raise__submit"
                  disabled={disabled || !validRaise}
                  onClick={() => onAction('raise', amount)}
                >
                  {isShove ? '确认全下至' : opensBetting ? '确认下注' : '加注至'} {chip(shownAmount)}
                </button>
                <button type="button" className="raise__close" aria-label={`收起${sizingVerb}面板`} onClick={close}>×</button>
              </div>
            </div>
          </>
        )}
      </div>
    </section>
  )
}
