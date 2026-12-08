import { useEffect, useRef, useState } from 'react'
import type { ActionKind, OpponentNote, SavedDecision, StudyUpdate } from '../types'
import { actionText, chip, label } from '../format'
import { PlayingCard } from './PlayingCard'

export function OpponentNoteDialog({ name, note, busy, onSave, onClose }: {
  name: string
  note?: OpponentNote
  busy: boolean
  onSave: (text: string) => void
  onClose: () => void
}) {
  const [text, setText] = useState(note?.text ?? '')
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])
  return (
    <dialog className="opponent-note" ref={dialog} aria-labelledby="opponent-note-title"
      onCancel={event => { event.preventDefault(); if (!busy) onClose() }}>
      <form onSubmit={event => { event.preventDefault(); if (!busy) onSave(text.trim()) }}>
        <h2 id="opponent-note-title">{name} · 观察备注</h2>
        {note && <p>上次记录于第 {note.hand} 手</p>}
        <label>记一条当时观察到的公开行动
          <textarea maxLength={280} rows={3} value={text} disabled={busy}
            onChange={event => setText(event.target.value)} />
        </label>
        <div className="study-actions">
          <button className="btn btn--primary" type="submit" disabled={busy}>{text.trim() ? '保存备注' : '清空备注'}</button>
          <button className="btn" type="button" onClick={onClose} disabled={busy}>取消</button>
        </div>
      </form>
    </dialog>
  )
}

export function SavedDecisions({ entries, disabled, update, open, onOpen, onClose, failed, saving }: {
  entries: SavedDecision[]
  disabled: boolean
  update: (request: StudyUpdate) => void
  open: boolean
  onOpen: () => void
  onClose: () => void
  failed: boolean
  saving: boolean
}) {
  const [picked, setPicked] = useState<number | null>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const spot = entries.find(entry => entry.id === picked) ?? entries.at(-1)
  useEffect(() => {
    if (!open) return
    const element = dialog.current
    const previous = document.body.style.overflow
    element?.showModal()
    document.body.style.overflow = 'hidden'
    return () => {
      element?.close()
      document.body.style.overflow = previous
    }
  }, [open])
  if (!spot) return null
  const call = spot.legal_actions.find(action => action.type === 'call')?.amount ?? 0
  const after = spot.positions_to_act_after_hero.length ? spot.positions_to_act_after_hero.join('、') : '无人'
  const choiceName = (type: ActionKind | 'bet') => type === 'bet' ||
    (type === 'raise' && spot.legal_actions.some(option => option.opens_betting)) ? '下注' : label[type]
  return (
    <section className="panel saved-decisions" aria-label="已记决定">
      <button className="btn saved-decisions__open" type="button" disabled={disabled} onClick={onOpen}>
        已记决定 <span className="record__meta">{entries.length}</span>
      </button>
      {open && <dialog className="saved-decisions__dialog" ref={dialog} aria-labelledby="saved-decisions-title"
        onCancel={event => { event.preventDefault(); if (!saving) onClose() }}>
      <header className="saved-decisions__head">
        <h2 id="saved-decisions-title">回看已记决定</h2>
        <button type="button" className="btn" disabled={saving} onClick={onClose}>返回牌桌</button>
      </header>
      <div className="study-body">
        {failed && <p role="alert">记录未确认。返回牌桌后可重新读取。</p>}
        <label>选择决定
          <select value={spot.id} onChange={event => setPicked(Number(event.target.value))}>
            {entries.map(entry => <option key={entry.id} value={entry.id}>
              {entry.id} · 第 {entry.hand} 手 · {entry.street} · {entry.position}
            </option>)}
          </select>
        </label>
        <div className="study-cards" role="group" aria-label="当时的手牌与公共牌">
          <span>手牌</span>{spot.hero_cards.map(card => <PlayingCard key={card} value={card} size="sm" />)}
          <span>公牌</span>{spot.community_cards.length
            ? spot.community_cards.map(card => <PlayingCard key={card} value={card} size="sm" />) : '尚未发出'}
        </div>
        <p>底池 {chip(spot.pot)} · 本街已投 {chip(spot.put_in)} · 身后 {chip(spot.stack)} · 需补 {chip(call)}</p>
        <p>{call ? '跟注后' : '过牌后'}待行动 {after}
          {spot.current_price_callers != null ? ` · 本价已跟 ${spot.current_price_callers.length} 人` : ''}</p>
        <details>
          <summary>当时的公开行动与有效筹码</summary>
          <ol className="study-list">{spot.actions.map((event, index) =>
            <li key={index}>{event.street} · {event.position} {event.actor} · {actionText(event)}</li>)}</ol>
          <ul className="study-list">{spot.opponents.map(other => <li key={other.position}>
            {other.position} {other.name} · 剩余有效筹码 {chip(other.effective_stack)}
          </li>)}</ul>
        </details>
        <div className="study-actions" aria-label="重新选择动作">
          {spot.legal_actions.map(option => <button key={option.type} className="btn" disabled={disabled}
            aria-pressed={spot.recalled_action === option.type}
            onClick={() => update({ operation: 'recall', identifier: spot.id, action: option.type })}>
            {choiceName(option.type)}
          </button>)}
        </div>
        {spot.recalled_action && <p aria-live="polite">
          这次选择{choiceName(spot.recalled_action)}。{spot.original
            ? `原决定为${choiceName(spot.original.type)}${spot.original.amount == null ? '' : ` ${chip(spot.original.amount)}`}。`
            : '原决定尚未出手。'}
        </p>}
      </div>
      </dialog>}
    </section>
  )
}
