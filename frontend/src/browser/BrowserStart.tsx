import { useEffect, useLayoutEffect, useState } from 'react'
import App from '../App'
import { startBrowserGame } from './transport'
import { loadTableAppearance } from '../tableAppearance'

type Phase = 'download' | 'deal' | 'ready' | 'failed'

export function BrowserStart() {
  const [phase, setPhase] = useState<Phase>('download')
  const [attempt, setAttempt] = useState(0)
  useLayoutEffect(() => {
    document.documentElement.dataset.tableAppearance = loadTableAppearance()
  }, [])

  useEffect(() => {
    let current = true
    function update(value: Phase) { if (current) setPhase(value) }
    startBrowserGame(update).then(() => update('ready'), () => update('failed'))
    return () => { current = false }
  }, [attempt])

  const ready = phase === 'ready'
  const failed = phase === 'failed'
  if (ready) return <App />

  return (
    <main className="boot boot--setup" aria-busy={!failed}>
      <section className="boot__card setup-card">
        <span className="boot__pip" aria-hidden="true">♠</span>
        <h1>牌桌手记</h1>
        <p aria-live="polite">{failed ? '牌桌暂时没打开，检查网络后可重试。'
          : phase === 'deal' ? '规则已载入，正在初始化九人桌…' : '德州练习 · 默认九人混合桌'}</p>
        <div className="setup-card__actions">
          {failed ? <button type="button" className="btn btn--primary" onClick={() => {
            setPhase('download')
            setAttempt(value => value + 1)
          }}>重新加载牌桌</button> : (
            <button type="button" className="btn btn--primary" disabled>正在初始化牌桌…</button>
          )}
        </div>
      </section>
    </main>
  )
}
