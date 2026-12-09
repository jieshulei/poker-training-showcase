/* Served beside its dependencies. Only the Web Worker loads Python. */
const base = new URL('./', self.location.href)
const python = new URL('pyodide/', base)
const mirror = new URL(`https://cdn.jsdelivr.net/pyodide/v${distribution.pyodide}/full/`)
const nativeFetch = self.fetch.bind(self)
const hasGzip = typeof DecompressionStream === 'function'
const useMirrorFirst = self.location.protocol === 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(self.location.hostname)
let engine
let queue = Promise.resolve()

function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(signal.reason); return }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel)
      resolve()
    }, ms)
    function cancel() {
      clearTimeout(timer)
      reject(signal.reason)
    }
    signal.addEventListener('abort', cancel, { once: true })
  })
}

async function download(url, file, controller, wait = 0) {
  const { signal } = controller
  if (wait) await delay(wait, signal)
  const timeout = setTimeout(() => controller.abort(), 65_000)
  try {
    const response = await nativeFetch(url, { signal, credentials: 'omit', referrerPolicy: 'no-referrer' })
    if (response.status !== 200) throw new Error(`${url.pathname}: HTTP ${response.status}`)
    let result = await response.arrayBuffer()
    if (url.pathname.endsWith('.gz')) {
      const marker = new Uint8Array(result, 0, Math.min(result.byteLength, 2))
      if (marker[0] === 31 && marker[1] === 139) {
        const stream = new Blob([result]).stream().pipeThrough(new DecompressionStream('gzip'))
        result = await new Response(stream).arrayBuffer()
      }
    }
    if (result.byteLength !== file.bytes) throw new Error(`${url.pathname}: incomplete runtime file`)
    const digest = await crypto.subtle.digest('SHA-256', result)
    const hex = Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('')
    if (hex !== file.sha256) throw new Error(`${url.pathname}: runtime integrity mismatch`)
    return result
  } finally {
    clearTimeout(timeout)
  }
}

function asset(name, file) {
  const isPyodideAsset = file.mirror === true
  const local = new URL(hasGzip && file.compressed ? file.compressed : name, isPyodideAsset ? python : base)
  const remote = isPyodideAsset ? new URL(name, mirror) : file.mirror ? new URL(file.mirror) : null
  if (!remote) return download(local, file, new AbortController())
  const choices = useMirrorFirst ? [remote, local] : [local, remote]
  const sources = choices.map(() => new AbortController())
  // Each required file may use either source. Only a complete, verified file
  // can win, and the second transfer is cancelled as soon as one succeeds.
  const bytes = choices.map((url, index) => download(url, file, sources[index], index ? 1100 : 0))
  return Promise.any(bytes).finally(() => sources.forEach(source => source.abort()))
}

function importVerified(bytes) {
  const script = URL.createObjectURL(new Blob([bytes], { type: 'text/javascript' }))
  try { importScripts(script) }
  finally { URL.revokeObjectURL(script) }
}

async function dispatch(functionName, message) {
  engine.globals.set('__poker_message__', JSON.stringify(message))
  try {
    return await engine.runPythonAsync(`await ${functionName}(__poker_message__)`)
  } finally {
    engine.globals.delete('__poker_message__')
  }
}

async function start(message) {
  self.postMessage({ type: 'phase', phase: 'download' })
  const files = new Map(Object.entries(distribution.files).map(([name, file]) => {
    const promise = asset(name, file)
    promise.catch(() => {}) // All files are checked before initialization, even if others fail first.
    return [name, promise]
  }))
  self.fetch = async (input, options) => {
    const url = new URL(input instanceof Request ? input.url : String(input), base)
    if (url.origin !== python.origin || !url.pathname.startsWith(python.pathname)) return nativeFetch(input, options)
    const name = url.pathname.slice(python.pathname.length)
    const ready = files.get(name)
    if (!ready) throw new Error(`Runtime did not declare ${name}`)
    const contentType = name.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream'
    return new Response(await ready, { headers: { 'Content-Type': contentType } })
  }
  try {
    const [loader, glue] = await Promise.all([files.get('pyodide.js'), files.get('pyodide.asm.js')])
    importVerified(loader)
    importVerified(glue)
    const [pyodide, source] = await Promise.all([
      self.loadPyodide({ indexURL: python.href, packageBaseUrl: python.href, packages: distribution.packages }),
      files.get('poker-python.zip'),
      Promise.all(files.values()),
    ])
    engine = pyodide
    self.postMessage({ type: 'phase', phase: 'deal' })
    engine.unpackArchive(source, 'zip', { extractDir: '/poker' })
    await engine.runPythonAsync(
      'import sys\nsys.path.insert(0, "/poker")\nfrom bridge import start_browser_game, browser_request',
    )
    await dispatch('start_browser_game', message)
  } finally {
    self.fetch = nativeFetch
  }
  self.postMessage({ type: 'ready' })
}

self.addEventListener('message', ({ data }) => {
  queue = queue.then(async () => {
    if (data.type === 'init') {
      await start(data)
      return
    }
    const response = JSON.parse(await dispatch('browser_request', data.request))
    self.postMessage({ type: 'response', id: data.id, ...response })
  }).catch(error => {
    console.error('Browser poker engine:', error)
    self.postMessage({ type: 'error', id: data.id })
  })
})
