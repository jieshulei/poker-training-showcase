import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import { loadEnv } from 'vite'
import release from '../backend/app/release.json' with { type: 'json' }

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', 'VITE_')
  return {
    plugins: [react(), {
      name: 'poker-release-version',
      apply: 'build',
      transformIndexHtml(html) {
        if (env.VITE_BROWSER_PLAY !== '1') return html
        return html.replace('牌桌手记 · 本地扑克训练桌', '牌桌手记 · 浏览器训练桌')
          .replace('<div id="root"></div>', `<div id="root">
    <main class="boot boot--setup" aria-busy="true">
      <section class="boot__card setup-card">
        <span class="boot__pip" aria-hidden="true">♠</span>
        <h1>牌桌手记</h1>
        <p>德州练习 · 默认九人混合桌</p>
        <div class="setup-card__actions">
          <button type="button" class="btn btn--primary" disabled>正在初始化牌桌…</button>
        </div>
        <noscript>请开启 JavaScript 后重新打开。</noscript>
      </section>
    </main>
  </div>`)
          .replace(/\r+\n/g, '\n')
      },
      generateBundle() {
        this.emitFile({ type: 'asset', fileName: 'release.json', source: JSON.stringify(release) + '\n' })
      },
    }],
    server: { proxy: { '/api': env.VITE_API_PROXY_TARGET ?? 'http://127.0.0.1:18023' } },
    test: { environment: 'jsdom', setupFiles: './src/testSetup.ts', css: true, globals: true, exclude: ['e2e/**', 'node_modules/**', 'dist/**'] },
  }
})
