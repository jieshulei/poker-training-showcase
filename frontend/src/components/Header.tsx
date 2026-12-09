import type { TableView, TrainingSettings } from '../types'
import { handNumber } from '../format'

export function TeachingToggle({ enabled, disabled, onToggle }: {
  enabled: boolean
  disabled: boolean
  onToggle: (enabled: boolean) => void
}) {
  return (
    <button
      type="button"
      className={`teach-toggle ${enabled ? 'is-on' : ''}`}
      aria-label={`教学模式：${enabled ? '开' : '关'}`}
      aria-pressed={enabled}
      disabled={disabled}
      onClick={() => onToggle(!enabled)}
    >
      <span className="teach-toggle__dot" aria-hidden="true" />
      <span>教学</span>
      <strong>{enabled ? '开' : '关'}</strong>
    </button>
  )
}

export function Header({ table, pending, unconfirmed, busy, onToggleTeaching, onNewHand, onOpenSettings, singleHand = false }: {
  table: TableView
  pending: string | null
  unconfirmed: boolean
  busy: boolean
  onToggleTeaching: (enabled: boolean) => void
  onNewHand: () => void
  onOpenSettings: () => void
  singleHand?: boolean
}) {
  const settings: TrainingSettings = table.settings ?? { auto_rebuy: true, reveal_all_cards: true, teaching_mode: false }
  const blocked = busy || unconfirmed
  const connection = unconfirmed ? '待确认' : pending ? '同步中' : '已连接'
  const number = handNumber(table.hand_id)

  return (
    <header className="topbar">
      <div className="brand">
        <span className="brand__pip" aria-hidden="true">♠</span>
        <div className="brand__text">
          <h1>牌桌手记</h1>
          {singleHand && <span style={{ display: 'block', fontSize: 11, color: 'var(--muted)' }}>
            单手试玩 · 固定加注尺度
          </span>}
        </div>
      </div>

      <div className="topbar__meta" aria-label="牌桌信息">
        <span>{table.player_count ?? table.seats.length} 人桌</span>
        <i aria-hidden="true" />
        <span>{table.blinds ?? '0.5 / 1 bb'}</span>
        {number && <><i aria-hidden="true" /><span>第 {number} 手</span></>}
      </div>

      <div className="topbar__actions">
        {!singleHand && <span className={`conn ${unconfirmed ? 'is-warn' : pending ? 'is-busy' : ''}`} title={unconfirmed ? '上次操作结果尚未确认' : '本地服务已连接'}>
          <i aria-hidden="true" /><span className="conn__text">{connection}</span>
        </span>}
        {!singleHand && <TeachingToggle enabled={settings.teaching_mode} disabled={blocked} onToggle={onToggleTeaching} />}
        <button type="button" className="btn btn--newhand" disabled={blocked} onClick={onNewHand}
          title={singleHand ? '重新打这手牌' : table.terminal ? '开始下一手' : '当前手未结束，将直接开始下一手'}>
          {singleHand ? '重打本手' : '新一手'}
        </button>
        {!singleHand && <button type="button" className="icon-btn" aria-label="训练设置" disabled={blocked} onClick={onOpenSettings}>
          <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
            <path d="M3 6h8M16 6h1M3 14h3M11 14h6" fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="1.6" />
            <circle cx="13" cy="6" r="2.2" fill="none" stroke="currentColor" strokeWidth="1.6" />
            <circle cx="8" cy="14" r="2.2" fill="none" stroke="currentColor" strokeWidth="1.6" />
          </svg>
        </button>}
      </div>
    </header>
  )
}
