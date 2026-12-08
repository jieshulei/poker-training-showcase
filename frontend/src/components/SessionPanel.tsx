import type { SessionClassifications, TableView } from '../types'
import { signedChip } from '../format'

const DIM_LABELS: Record<string, string> = {
  position: '位置',
  street: '街道',
  pot_type: '底池类型',
  stack: '有效筹码',
}

function Sparkline({ values }: { values: number[] }) {
  if (values.length < 3) return null
  const width = 300
  const height = 76
  const pad = 8
  const min = Math.min(0, ...values)
  const max = Math.max(0, ...values)
  const span = max - min || 1
  const x = (index: number) => pad + (width - pad * 2) * index / (values.length - 1)
  const y = (value: number) => pad + (height - pad * 2) * (1 - (value - min) / span)
  const line = values.map((value, index) => `${index === 0 ? 'M' : 'L'}${x(index).toFixed(1)} ${y(value).toFixed(1)}`).join(' ')
  const area = `${line} L${x(values.length - 1).toFixed(1)} ${y(min).toFixed(1)} L${x(0).toFixed(1)} ${y(min).toFixed(1)} Z`
  const last = values[values.length - 1]
  const zeroLine = y(0)

  return (
    <section className="spark" aria-label="本次训练净结果曲线">
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`净结果曲线，共 ${values.length} 手，当前 ${last} bb`}>
        <line className="spark__zero" x1={pad} x2={width - pad} y1={zeroLine} y2={zeroLine} />
        <path className="spark__area" d={area} />
        <path className="spark__line" d={line} />
        <circle className="spark__dot" cx={x(values.length - 1)} cy={y(last)} r="3" />
      </svg>
      <p className="spark__caption">第 {values.length} 手累计 <b className={last > 0 ? 'is-up' : last < 0 ? 'is-down' : ''}>{last} bb</b><span>记录用曲线，不代表单手决策对错</span></p>
    </section>
  )
}

function Classifications({ classifications }: { classifications?: SessionClassifications }) {
  const dimensions = classifications
    ? Object.entries(classifications).filter(([, buckets]) => Object.keys(buckets).length > 0)
    : []
  if (dimensions.length === 0) {
    return <p className="classification__empty">完成更多独立决策后生成分类统计。估损为范围模型即时估计，不是精确 EV。</p>
  }
  return (
    <div className="classification">
      {dimensions.map(([dim, buckets]) => (
        <section className="classification__dim" key={dim}>
          <h3>{DIM_LABELS[dim] ?? dim}</h3>
          <ul>
            {Object.entries(buckets).map(([category, bucket]) => {
              const topTag = bucket.tags[0]
              return (
                <li key={category}>
                  <span className="classification__cat">{category}</span>
                  <b className="classification__count">{bucket.decisions}<small> 决策</small></b>
                  {topTag && <span className="classification__tag">{topTag.label}×{topTag.count}</span>}
                  {bucket.loss_bb[1] > 0 && <span className="classification__loss">估损 {bucket.loss_bb[0].toFixed(1)}–{bucket.loss_bb[1].toFixed(1)}bb</span>}
                </li>
              )
            })}
          </ul>
        </section>
      ))}
    </div>
  )
}

export function SessionPanel({ table }: { table: TableView }) {
  const session = table.session
  const net = session?.net ?? 0
  const hands = session?.hands ?? 0
  const leak = session?.top_leaks?.[0]
  const adjusted = session?.opponent_adjustment && session.opponent_adjustment !== 'neutral'

  return (
    <details className="panel session" aria-label="本次训练">
      <summary className="record__summary">
        <span>本次训练</span>
        <span className="session-summary">
          {hands > 0 ? <>已完成 {hands} 手 <b className={net > 0 ? 'is-up' : net < 0 ? 'is-down' : ''}>{signedChip(net)}</b></> : '尚未完成牌局'}
        </span>
      </summary>

      <div className="session__net">
        <span className="eyebrow">记录净结果</span>
        <strong className={net > 0 ? 'is-up' : net < 0 ? 'is-down' : ''}>{signedChip(net)}</strong>
      </div>

      <Sparkline values={session?.net_history ?? []} />

      <dl className="session__stats">
        <div><dt>完成手数</dt><dd>{hands}</dd></div>
        <div><dt>独立决策</dt><dd>{session?.decision_samples ?? 0}</dd></div>
        <div><dt>教学辅助</dt><dd>{session?.assisted_samples ?? 0}</dd></div>
      </dl>

      {leak && (
        <div className="session__leak">
          <span>当前首要练习</span>
          <strong>{leak.label}</strong>
          <em>{leak.count} 次</em>
        </div>
      )}

      {adjusted && <p className="session__adjust">对手已根据你的公开行动做有限调整。</p>}

      <details className="details">
        <summary>详细统计<span>四维分类 · 仅独立决策</span></summary>
        <Classifications classifications={session?.classifications} />
      </details>

      <p className="session__note">
        教学与复盘是范围模型估计，不是精确 GTO。{table.session_persistent
          ? '当前手和训练统计自动保存，在同一浏览器可续练。'
          : '所有数据只保存在本次本地运行中。'}
      </p>
    </details>
  )
}
