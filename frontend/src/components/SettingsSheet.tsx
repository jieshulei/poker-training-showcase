import { useEffect, useRef, useState } from 'react'
import type { ActionPace } from '../tablePlayback'
import type { TableStyle, TableView, TrainingSettings } from '../types'
import { chip } from '../format'
import { TABLE_APPEARANCES, type TableAppearance } from '../tableAppearance'
import { DEFAULT_STYLE, styleName, stylePreview, TableStylePicker } from './TableStylePicker'

export function SettingsSheet({ open, table, busy, unconfirmed, onClose, onSettings, onSeats, onStyle, onReset, onRebuy, actionPace, sound, appearance }: {
  open: boolean
  table: TableView
  busy: boolean
  unconfirmed: boolean
  onClose: () => void
  onSettings: (patch: Partial<TrainingSettings>) => void
  onSeats: (count: number) => void
  onStyle: (count: number, style: TableStyle) => void
  onReset: () => void
  onRebuy: () => void
  actionPace?: { value: ActionPace; onChange: (value: ActionPace) => void }
  sound?: { enabled: boolean; onChange: (enabled: boolean) => void }
  appearance?: { value: TableAppearance; onChange: (value: TableAppearance) => void }
}) {
  const current = table.player_count ?? table.seats.length
  const [selected, setSelected] = useState(current)
  const [confirmReset, setConfirmReset] = useState(false)
  const [style, setStyle] = useState(table.table_style ?? DEFAULT_STYLE)
  const [changingStyle, setChangingStyle] = useState(false)
  const sheetRef = useRef<HTMLElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const settings = table.settings ?? { auto_rebuy: true, reveal_all_cards: true, teaching_mode: false }
  const hero = table.seats.find(seat => seat.isHero)
  const busted = Boolean(table.terminal && hero?.stack === 0)
  const blocked = busy || unconfirmed

  useEffect(() => { setSelected(current) }, [current, open])
  useEffect(() => { if (open) setConfirmReset(false) }, [open])
  useEffect(() => {
    setChangingStyle(false)
    setStyle(table.table_style ?? DEFAULT_STYLE)
  }, [open, table.table_style])

  useEffect(() => {
    if (!open) return
    const previous = document.activeElement as HTMLElement | null
    const bodyOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    closeRef.current?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); onClose(); return }
      if (event.key !== 'Tab') return
      const nodes = [...(sheetRef.current?.querySelectorAll<HTMLElement>('button, input, select, summary, [href], [tabindex]:not([tabindex="-1"])') ?? [])]
        .filter(node => !node.hasAttribute('disabled') && node.offsetParent !== null)
      if (nodes.length === 0) return
      const first = nodes[0]
      const last = nodes[nodes.length - 1]
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      document.body.style.overflow = bodyOverflow
      previous?.focus()
    }
  }, [open, onClose])

  if (!open) return null

  const submitSeats = () => { onSeats(selected); onClose() }

  return (
    <div className="sheet-layer">
      <div className="sheet-scrim" onClick={onClose} aria-hidden="true" />
      <section className="sheet" role="dialog" aria-modal="true" aria-labelledby="settings-title" ref={sheetRef}>
        <header className="sheet__head">
          <div>
            <span className="eyebrow">SETTINGS</span>
            <h2 id="settings-title">训练设置</h2>
          </div>
          <button ref={closeRef} type="button" className="icon-btn" aria-label="关闭设置" onClick={onClose}>×</button>
        </header>

        <div className="sheet__body">
          {appearance && <fieldset className="sheet__section table-appearance">
            <legend>牌桌外观</legend>
            <div className="table-appearance__choices">
              {TABLE_APPEARANCES.map(option => (
                <label key={option.id} className="table-appearance__option">
                  <input type="radio" name="table-appearance" value={option.id}
                    checked={appearance.value === option.id} onChange={() => appearance.onChange(option.id)} />
                  <span className="table-appearance__swatch" style={{ backgroundColor: option.color }} aria-hidden="true" />
                  {option.label}
                </label>
              ))}
            </div>
          </fieldset>}
          <section className="sheet__section">
            <h3>桌风 · {styleName(table.table_style)}</h3>
            {changingStyle ? (
              <>
                <TableStylePicker value={style} disabled={blocked} onChange={setStyle} />
                <div className="confirm">
                  <p>开新桌会清空当前手牌、本次训练统计和筹码。</p>
                  <div className="confirm__actions">
                    <button type="button" className="btn btn--danger" disabled={blocked}
                      onClick={() => { onStyle(current, style); onClose() }}>确认换桌</button>
                    <button type="button" className="btn"
                      onClick={() => { setStyle(table.table_style ?? DEFAULT_STYLE); setChangingStyle(false) }}>取消换桌</button>
                  </div>
                </div>
              </>
            ) : (
              <>
                {table.table_style && <p className="sheet__hint">{stylePreview(table.table_style)}</p>}
                <button type="button" className="btn btn--block" disabled={blocked}
                  onClick={() => setChangingStyle(true)}>更换桌风</button>
              </>
            )}
          </section>

          <section className="sheet__section">
            <h3>牌桌人数</h3>
            <div className="seat-picker" role="group" aria-label="牌桌人数">
              {[6, 7, 8, 9].map(count => (
                <button
                  key={count}
                  type="button"
                  aria-label={`${count} 人`}
                  aria-pressed={selected === count}
                  disabled={blocked}
                  onClick={() => setSelected(count)}
                >
                  {count}<small>人</small>
                </button>
              ))}
            </div>
            <p className="sheet__hint">
              含你在内共 6–9 人。换人数会重开牌桌，清空当前手牌、本次统计和筹码。
            </p>
            <button type="button" className="btn btn--block" disabled={blocked || selected === current} onClick={submitSeats}>
              {selected === current ? `当前已是 ${selected} 人桌` : `按 ${selected} 人重开牌桌`}
            </button>
          </section>

          <section className="sheet__section">
            <h3>训练方式</h3>
            <label className="switch-row">
              <span className="switch-row__text">
                <strong>自动补码</strong>
                <small>归零后参考桌上有效筹码补码；当前建议 {chip(table.recommended_buyin ?? 40000)}</small>
              </span>
              <span className="switch">
                <input type="checkbox" checked={settings.auto_rebuy} disabled={blocked} onChange={event => onSettings({ auto_rebuy: event.target.checked })} />
                <span className="switch__track" aria-hidden="true"><span className="switch__thumb" /></span>
              </span>
            </label>
            {table.table_style && <label className="switch-row">
              <span className="switch-row__text">
                <strong>结算时自动展示对手底牌</strong>
                <small>关闭时，点结算牌桌上的头像可单独查看。</small>
              </span>
              <span className="switch">
                <input type="checkbox" checked={Boolean(settings.auto_show_review)} disabled={blocked} onChange={event => onSettings({ auto_show_review: event.target.checked })} />
                <span className="switch__track" aria-hidden="true"><span className="switch__thumb" /></span>
              </span>
            </label>}
            <label className="switch-row">
              <span className="switch-row__text">
                <strong>{table.table_style ? '批量亮牌包含弃牌者' : '结束后看所有底牌'}</strong>
                <small>{table.table_style ? '点头像可以单独查看已弃牌的座位。' : '包含已弃牌的机器人。'}</small>
              </span>
              <span className="switch">
                <input type="checkbox" checked={settings.reveal_all_cards} disabled={blocked} onChange={event => onSettings({ reveal_all_cards: event.target.checked })} />
                <span className="switch__track" aria-hidden="true"><span className="switch__thumb" /></span>
              </span>
            </label>
            <label className="switch-row">
              <span className="switch-row__text">
                <strong>教学模式</strong>
                <small>{settings.independent_practice ? '轮到你时先出一道问题，可选看提示或答案' : '轮到你时，用白话建议动作、金额和一句理由'}</small>
              </span>
              <span className="switch">
                <input type="checkbox" checked={settings.teaching_mode} disabled={blocked} onChange={event => onSettings({ teaching_mode: event.target.checked })} />
                <span className="switch__track" aria-hidden="true"><span className="switch__thumb" /></span>
              </span>
            </label>
            {settings.independent_practice !== undefined && (
              <label className="switch-row">
                <span className="switch-row__text"><strong>教学方式</strong></span>
                <select className="coach-mode" value={settings.independent_practice ? 'practice' : 'direct'} disabled={blocked}
                  onChange={event => onSettings({ independent_practice: event.target.value === 'practice', teaching_mode: true })}>
                  <option value="direct">直接指导</option>
                  <option value="practice">独立练习</option>
                </select>
              </label>
            )}
            {settings.show_bot_styles !== undefined && (
              <label className="switch-row">
                <span className="switch-row__text">
                  <strong>显示对手风格标签</strong>
                  <small>演示时查看。关掉后可通过公开行动练习读人。</small>
                </span>
                <span className="switch">
                  <input type="checkbox" checked={settings.show_bot_styles} disabled={blocked}
                    onChange={event => onSettings({ show_bot_styles: event.target.checked })} />
                  <span className="switch__track" aria-hidden="true"><span className="switch__thumb" /></span>
                </span>
              </label>
            )}
            {actionPace && (
              <label className="switch-row">
                <span className="switch-row__text">
                  <strong>动作节奏</strong>
                  <small>快速仅展示关键动作，标准依次展示，模拟思考增加停顿。</small>
                </span>
                <select className="coach-mode" aria-label="动作节奏" value={actionPace.value} disabled={blocked}
                  onChange={event => actionPace.onChange(event.target.value as ActionPace)}>
                  <option value="fast">快速</option>
                  <option value="standard">标准</option>
                  <option value="thinking">模拟思考</option>
                </select>
              </label>
            )}
            {sound && (
              <label className="switch-row">
                <span className="switch-row__text">
                  <strong>牌桌音效</strong>
                  <small>发牌、出手和派彩时播放。</small>
                </span>
                <span className="switch">
                  <input type="checkbox" checked={sound.enabled} onChange={event => sound.onChange(event.target.checked)} />
                  <span className="switch__track" aria-hidden="true"><span className="switch__thumb" /></span>
                </span>
              </label>
            )}
          </section>

          <section className="sheet__section">
            <h3>本次训练</h3>
            {busted && (
              <button type="button" className="btn btn--primary btn--block" disabled={blocked} onClick={() => { onRebuy(); onClose() }}>
                补至 {chip(table.recommended_buyin ?? 40000)} 并开始新一手
              </button>
            )}
            {!confirmReset
              ? <button type="button" className="btn btn--block" disabled={blocked} onClick={() => setConfirmReset(true)}>清空本次训练统计</button>
              : (
                <div className="confirm">
                  <p>清空手数、净结果与决策样本，并以当前筹码重新建立净结果基线。确定吗？</p>
                  <div className="confirm__actions">
                    <button type="button" className="btn btn--danger" disabled={blocked} onClick={() => { onReset(); setConfirmReset(false); onClose() }}>确认清空</button>
                    <button type="button" className="btn" onClick={() => setConfirmReset(false)}>取消</button>
                  </div>
                </div>
              )}
          </section>

          <p className="sheet__note">
            {appearance ? '外观、音效和动作节奏由浏览器记住。' : '音效和动作节奏由浏览器记住。'}{table.session_persistent
              ? '牌桌设置会和训练进度一同保存。'
              : '牌桌设置在本地服务重启后恢复默认。'}教学与复盘采用范围模型估计。
          </p>
        </div>
      </section>
    </div>
  )
}
