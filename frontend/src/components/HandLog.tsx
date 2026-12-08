import { useEffect, useRef } from 'react'
import type { Action, TableView } from '../types'
import { actionText, isAggressive, splitSeatName, streetClass } from '../format'

export function HandLog({ table, open, onOpenChange }: {
  table: TableView
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const bodyRef = useRef<HTMLDivElement>(null)
  const summaryRef = useRef<HTMLElement>(null)
  const positions = new Map(table.seats.map(seat => [seat.id, seat.position]))
  const positionOf = (action: Action) => action.position ?? positions.get(action.seat_id ?? '')
  const latest = table.actions.at(-1)
  const recentActions = table.actions.slice(-3)
  const streets = table.actions.reduce<Array<{ name: string; actions: typeof table.actions }>>((groups, action) => {
    const name = action.street ?? table.street
    const group = groups.at(-1)
    if (group?.name === name) group.actions.push(action)
    else groups.push({ name, actions: [action] })
    return groups
  }, [])

  useEffect(() => {
    const element = bodyRef.current
    if (open && element) element.scrollTop = element.scrollHeight
  }, [open, table.actions.length, table.hand_id])

  return (
    <details className="panel log" aria-label="本手行动线" open={open} onKeyDown={event => {
      if (open && event.key === 'Escape') {
        event.stopPropagation()
        onOpenChange(false)
        summaryRef.current?.focus()
      }
    }}>
      <summary ref={summaryRef} className="record__summary" onClick={event => { event.preventDefault(); onOpenChange(!open) }}>
        <span>本手行动线</span>
        <span className="log__preview">
          {recentActions.length === 0 ? '暂无动作' : recentActions.map((action, index) => {
            const actor = splitSeatName(action.actor).short
            const move = actionText(action)
            const allIn = action.all_in ? ' 全下' : ''
            const position = positionOf(action)
            return (
              <span className="log__preview-action" key={table.actions.length - recentActions.length + index}
                title={`${position ? `${position} ` : ''}${actor} ${move}${allIn}`}>
                {actor} {move}{allIn}
              </span>
            )
          })}
        </span>
      </summary>
      <div className="log__details">
        <p className="log__note">金额为本街累计投入</p>

        <div className="log__body" ref={bodyRef}>
          {streets.length === 0
            ? <p className="log__empty">等待第一项行动。机器人行动会在这里按街道记录。</p>
            : streets.map(group => (
              <section className={`log__street log__street--${streetClass(group.name)}`} key={group.name} aria-label={group.name}>
                <h3>{group.name}</h3>
                <ol>
                  {group.actions.map((action, index) => (
                    <li
                      key={`${group.name}-${action.actor}-${index}`}
                      className={`log__line${action.actor === '你' ? ' is-hero' : ''}${isAggressive(action) ? ' is-aggressive' : ''}${action === latest ? ' is-latest' : ''}`}
                    >
                      <strong className="log__actor" title={action.actor}>
                        {positionOf(action) && <small className="position-mark">{positionOf(action)}</small>}
                        <span>{splitSeatName(action.actor).short}</span>
                      </strong>
                      <span>
                        {actionText(action)}
                        {action.all_in && <em className="log__allin">全下</em>}
                        {action.reason_tag === 'stack_to_pot_commit' && (
                          <em className="log__tag" title="筹码相对底池较少，可能用宽范围投入；不是牌力保证。">筹码压力</em>
                        )}
                      </span>
                    </li>
                  ))}
                </ol>
              </section>
            ))}
        </div>

        {table.terminal && (
          <footer className="log__foot">
            <span className="log__dot" aria-hidden="true" />
            {table.settings?.reveal_all_cards && table.review_cards_revealed !== false
              ? '本手所有底牌已公开，可对照行动复盘'
              : table.result?.reason === 'showdown' && table.review_cards_revealed !== false
                ? '摊牌者底牌与结果已公开'
                : '本手结算已记录'}
          </footer>
        )}
      </div>
    </details>
  )
}
