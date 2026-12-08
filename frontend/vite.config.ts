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
      generateBundle() {
        this.emitFile({ type: 'asset', fileName: 'release.json', source: JSON.stringify(release) + '\n' })
      },
    }],
    server: { proxy: { '/api': env.VITE_API_PROXY_TARGET ?? 'http://127.0.0.1:18023' } },
    test: { environment: 'jsdom', setupFiles: './src/testSetup.ts', css: true, globals: true, exclude: ['e2e/**', 'node_modules/**', 'dist/**'] },
  }
})
