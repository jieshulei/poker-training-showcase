import { useEffect, useState } from 'react'
import App from '../App'
import type { TableView } from '../types'
import { startBrowserGame } from './transport'

type Phase = 'download' | 'deal' | 'ready' | 'failed'

function publicOpening(): TableView | undefined {
  const encoded = document.getElementById('poker-opening')?.textContent
  if (!encoded) return undefined
  try { return JSON.parse(encoded) as TableView } catch { return undefined }
}

export function BrowserStart() {
  const [phase, setPhase] = useState<Phase>('download')
  const [attempt, setAttempt] = useState(0)
  const [preview] = useState(publicOpening)

  useEffect(() => {
    let current = true
    function update(value: Phase) { if (current) setPhase(value) }
    startBrowserGame(update).then(() => update('ready'), () => update('failed'))
    return () => { current = false }
  }, [attempt])

  const ready = phase === 'ready'
  const failed = phase === 'failed'
  const message = failed ? '牌桌暂时没打开，检查网络后可重试。'
    : phase === 'deal' ? '规则已载入，正在发牌…' : '首次初始化，稍等即可。'
  const retry = failed && <button type="button" className="btn btn--primary" onClick={() => {
    setPhase('download')
    setAttempt(value => value + 1)
  }}>重新加载牌桌</button>

  if (preview || ready) return (
    <>
      <App preview={preview} engineReady={ready} />
      {!ready && (
        <aside role="status" style={{
          position: 'fixed', zIndex: 35, insetInline: 12, bottom: 'max(10px, env(safe-area-inset-bottom))',
          width: 'fit-content', maxWidth: 'calc(100% - 24px)', marginInline: 'auto',
          padding: '8px 14px', border: '1px solid var(--rule-strong)', borderRadius: 10,
          textAlign: 'center', background: 'var(--paper-raised)', color: 'var(--ink)', boxShadow: 'var(--shadow-md)',
        }}>
          <p style={{ margin: failed ? '0 0 6px' : 0 }}>{message}</p>
          {retry}
        </aside>
      )}
    </>
  )

  return (
    <main className="boot" aria-live="polite" aria-busy={!failed}>
      <div className="boot__card">
        <span className="boot__pip" aria-hidden="true">♠</span>
        <h1>{failed ? '牌桌暂时没打开' : '正在铺开牌桌'}</h1>
        <p>{message}</p>
        {retry}
      </div>
    </main>
  )
}
