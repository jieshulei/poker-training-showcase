import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import { loadEnv } from 'vite'
import release from '../backend/app/release.json' with { type: 'json' }

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', ['VITE_', 'POKER_BROWSER_'])
  const browser = env.VITE_BROWSER_PLAY === '1'
  return {
    plugins: [react(), {
      name: 'poker-release-version',
      apply: 'build',
      transformIndexHtml(html) {
        if (!browser) return html
        const opening = env.POKER_BROWSER_OPENING
        return html
          .replace(/\r+\n/g, '\n')
          .replace('牌桌手记 · 本地扑克训练桌', '牌桌手记 · 浏览器训练桌')
          .replace('<div id="root"></div>', `<div id="root">
    <main class="boot" aria-live="polite" aria-busy="true">
      <div class="boot__card">
        <span class="boot__pip" aria-hidden="true">♠</span>
        <h1>正在铺开牌桌</h1>
        <p>首次初始化，稍等即可。</p>
        <noscript>请开启 JavaScript 后重新打开。</noscript>
      </div>
    </main>
  </div>${opening ? `<script type="application/json" id="poker-opening">${opening}</script>` : ''}`)
      },
      generateBundle() {
        this.emitFile({ type: 'asset', fileName: 'release.json', source: JSON.stringify(release) + '\n' })
      },
    }],
    server: { proxy: { '/api': env.VITE_API_PROXY_TARGET ?? 'http://127.0.0.1:18023' } },
    test: { environment: 'jsdom', setupFiles: './src/testSetup.ts', css: true, globals: true, exclude: ['e2e/**', 'node_modules/**', 'dist/**'] },
  }
})
