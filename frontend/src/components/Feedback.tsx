import type { TableView } from '../types'
import { chip } from '../format'

export function Notice({ title, message, pending, onRefresh, onReload }: {
  title: string
  message: string
  pending: boolean
  onRefresh: () => void
  onReload: () => void
}) {
  return (
    <section className="banner" role="alert" aria-live="assertive">
      <div className="banner__text">
        <strong>{title}</strong>
        <p>{message}</p>
      </div>
      <div className="banner__actions">
        <button type="button" className="btn btn--primary btn--sm" disabled={pending} onClick={onRefresh}>
          {pending ? '读取中…' : '重新读取牌桌'}
        </button>
        <button type="button" className="btn btn--sm" onClick={onReload}>刷新页面</button>
      </div>
    </section>
  )
}

export function WaitingStrip({ table }: { table: TableView }) {
  const actor = table.seats.find(seat => seat.id === table.current_actor)
  const last = table.actions.at(-1)
  const name = actor?.name.split(' · ')[0] ?? '其他玩家'
  return (
    <section className="waiting" aria-label="等待其他玩家行动">
      <span className="waiting__pulse" aria-hidden="true" />
      <div className="waiting__text">
        <strong>等待 {name} 行动</strong>
        <span>{last ? `${last.actor.split(' · ')[0]} ${last.action}${last.amount ? ` ${chip(last.amount)}` : ''}` : '机器人会先完成行动，再轮到你。'}</span>
      </div>
      <span className="waiting__hint">行动会同步记录</span>
    </section>
  )
}
