const distribution = {"pyodide":"0.29.3","packages":["pydantic","pydecimal","sqlite3","ssl"],"files":{"poker-python.zip":{"bytes":595189,"sha256":"19697605567c26af4fccb4fdbf55cf60019bee9f19ed01268d855536658c5d8a","mirror":"https://cdn.jsdelivr.net/gh/jieshulei/poker-training-showcase@ff2aeed557e210cb3bf486aa239ae961edb4ee21/docs/beta20/runtime/poker-python.zip"},"pyodide.js":{"bytes":18597,"sha256":"718d40f1c015dd25ec724cc8fc4e2325d6a45a92ae225121ff6953f224a16f72","mirror":true},"pyodide.asm.js":{"bytes":1074322,"sha256":"1263f02b5b26099b96112378156f242dd98b39a8201ba7765e5fe3d455c5ce91","mirror":true,"compressed":"pyodide.asm.js.gz"},"pyodide.asm.wasm":{"bytes":8647684,"sha256":"e2f4ee75b325e35eb31bfb8c613d4dd5098f5502c156a97847686875b5025480","mirror":true,"compressed":"pyodide.asm.wasm.gz"},"python_stdlib.zip":{"bytes":2423989,"sha256":"4298b6ee445cb724c3973437da47789752b9e6ff4e26619026b283ec801fc46b","mirror":true},"pyodide-lock.json":{"bytes":120010,"sha256":"3256ffc76388de0e37f4b34d42ab484268d1afc675179ff97b2a5bb14f84ccac","mirror":true},"ssl-1.0.0-cp313-cp313-pyodide_2025_0_wasm32.whl":{"bytes":65178,"sha256":"23a3fe862983d6798a51a0a63ac55356891751084927a7bde979dc4d6d52e0b5","mirror":true},"libopenssl-1.1.1w.zip":{"bytes":796818,"sha256":"eaec7126f466a33ea4121fd230211bb01e9ad1c5748f3cd0b4b1c8677b4ac90a","mirror":true},"sqlite3-1.0.0-cp313-cp313-pyodide_2025_0_wasm32.whl":{"bytes":566301,"sha256":"aab7214b987a3803fca283a8221e4b9d3274abc05d0cf506ea1a2ae7e09e3bf0","mirror":true},"pydecimal-1.0.0-cp313-cp313-pyodide_2025_0_wasm32.whl":{"bytes":49195,"sha256":"de2ad05e281819096c73008eb8816b1ad5e7bc64a5539eabf2b131927a0e483a","mirror":true},"pydantic-2.12.5-py3-none-any.whl":{"bytes":463580,"sha256":"a56b56d0a0942fbd5cf24a9c9195eb5bdfeceea17ddb3e1cd174db43be4e88dc","mirror":true},"typing_inspection-0.4.2-py3-none-any.whl":{"bytes":14610,"sha256":"5c4d0bade04cec6ac0d03c227c8bdb7c59218e4c6d759b5ac0cea5c34f6a72aa","mirror":true},"annotated_types-0.7.0-py3-none-any.whl":{"bytes":11963,"sha256":"107c6d0a31af3ce347cad1990976cca76373de2ef51dfbffff84fe10cb7b2c19","mirror":true},"pydantic_core-2.41.5-cp313-cp313-pyodide_2025_0_wasm32.whl":{"bytes":1424987,"sha256":"dd259177c9159a866334e2ac040aca973b8205cc884b3297cb5b2dc6bef8d629","mirror":true},"typing_extensions-4.15.0-py3-none-any.whl":{"bytes":44613,"sha256":"b57583f623dd3df72e6ace8a4061c3e4f0683755165ef73b4cd44ac3df92ddb9","mirror":true}}};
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
