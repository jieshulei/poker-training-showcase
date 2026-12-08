/* Served beside its dependencies. Only the Web Worker loads Python. */
const base = new URL('./', self.location.href)
const python = new URL('pyodide/', base)
let engine
let queue = Promise.resolve()

async function dispatch(functionName, message) {
  engine.globals.set('__poker_message__', JSON.stringify(message))
  try {
    return await engine.runPythonAsync(`await ${functionName}(__poker_message__)`)
  } finally {
    engine.globals.delete('__poker_message__')
  }
}

async function start() {
  self.postMessage({ type: 'phase', phase: 'download' })
  importScripts(new URL('pyodide.js', python).href)
  const archive = fetch(new URL('poker-python.zip', base)).then(response => {
    if (!response.ok) throw new Error(`Could not download poker-python.zip: ${response.status}`)
    return response.arrayBuffer()
  })
  const interpreter = self.loadPyodide({
    indexURL: python.href,
    packages: ['sqlite3', 'pydantic', 'ssl', 'pydecimal'],
  })
  const [pyodide, source] = await Promise.all([interpreter, archive])
  engine = pyodide
  self.postMessage({ type: 'phase', phase: 'deal' })
  engine.unpackArchive(source, 'zip', { extractDir: '/poker' })
  await engine.runPythonAsync(
    'import sys\nsys.path.insert(0, "/poker")\nfrom bridge import start_browser_game, browser_request',
  )
  await engine.runPythonAsync('await start_browser_game()')
  self.postMessage({ type: 'ready' })
}

self.addEventListener('message', ({ data }) => {
  queue = queue.then(async () => {
    if (data.type === 'init') {
      await start()
      return
    }
    const response = JSON.parse(await dispatch('browser_request', data.request))
    self.postMessage({ type: 'response', id: data.id, ...response })
  }).catch(error => {
    console.error('Browser poker engine:', error)
    self.postMessage({ type: 'error', id: data.id })
  })
})
