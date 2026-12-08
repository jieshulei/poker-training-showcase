import { useCallback, useEffect, useRef, useState } from 'react'
import type { TableCue } from './tableCues'

const SOUND_STORAGE_KEY = 'poker.tableSound'

interface Voice {
  kind: 'noise' | 'tone'
  at: number
  duration: number
  frequency: number
  level: number
}

const voices: Record<TableCue, Voice[]> = {
  deal: [
    { kind: 'noise', at: 0, duration: 0.12, frequency: 2650, level: 0.27 },
    { kind: 'noise', at: 0.072, duration: 0.10, frequency: 1750, level: 0.19 },
  ],
  fold: [{ kind: 'noise', at: 0, duration: 0.095, frequency: 1450, level: 0.15 }],
  check: [
    { kind: 'tone', at: 0, duration: 0.06, frequency: 185, level: 0.16 },
    { kind: 'noise', at: 0, duration: 0.045, frequency: 970, level: 0.10 },
  ],
  chips: [
    { kind: 'noise', at: 0, duration: 0.047, frequency: 3700, level: 0.34 },
    { kind: 'tone', at: 0.016, duration: 0.063, frequency: 970, level: 0.13 },
  ],
  shove: [
    { kind: 'noise', at: 0, duration: 0.071, frequency: 2850, level: 0.36 },
    { kind: 'tone', at: 0.019, duration: 0.077, frequency: 590, level: 0.18 },
    { kind: 'noise', at: 0.064, duration: 0.070, frequency: 3500, level: 0.33 },
    { kind: 'noise', at: 0.121, duration: 0.073, frequency: 2250, level: 0.25 },
  ],
  award: [
    { kind: 'noise', at: 0, duration: 0.13, frequency: 1250, level: 0.22 },
    { kind: 'tone', at: 0.062, duration: 0.076, frequency: 760, level: 0.13 },
    { kind: 'noise', at: 0.119, duration: 0.093, frequency: 3050, level: 0.3 },
  ],
}

function createSoundEngine(Context: typeof AudioContext) {
  const context = new Context()
  const output = context.createGain()
  output.gain.value = 0.26
  const noise = context.createBuffer(1, Math.ceil(context.sampleRate * 0.16), context.sampleRate)
  const samples = noise.getChannelData(0)
  let random = 1
  for (let index = 0; index < samples.length; index++) {
    random = (Math.imul(random, 1664525) + 1013904223) >>> 0
    samples[index] = random / 0x80000000 - 1
  }
  output.connect(context.destination)
  return { context, output, noise }
}

function playVoices({ context, output, noise }: ReturnType<typeof createSoundEngine>, cue: TableCue) {
  const start = context.currentTime
  for (const voice of voices[cue]) {
    const begins = start + voice.at
    const ends = begins + voice.duration
    const envelope = context.createGain()
    envelope.gain.setValueAtTime(0, begins)
    envelope.gain.linearRampToValueAtTime(voice.level, begins + 0.004)
    envelope.gain.exponentialRampToValueAtTime(0.001, ends)
    envelope.connect(output)

    const source = voice.kind === 'noise' ? context.createBufferSource() : context.createOscillator()
    let filter: BiquadFilterNode | undefined
    if ('buffer' in source) {
      source.buffer = noise
      filter = context.createBiquadFilter()
      filter.type = 'bandpass'
      filter.frequency.value = voice.frequency
      filter.Q.value = 0.8
      source.connect(filter)
      filter.connect(envelope)
    } else {
      source.type = 'triangle'
      source.frequency.value = voice.frequency
      source.connect(envelope)
    }
    source.onended = () => {
      source.disconnect()
      filter?.disconnect()
      envelope.disconnect()
    }
    source.start(begins)
    source.stop(ends)
  }
}

function storedSoundPreference() {
  try {
    const saved = window.localStorage.getItem(SOUND_STORAGE_KEY)
    if (saved === 'on' || saved === 'off') return saved === 'on'
  } catch {
    // Some in-app browsers block storage. Use the same first-visit default.
  }
  return window.matchMedia?.('(pointer: coarse)').matches ?? false
}

export function useTableSound() {
  const [enabled, setEnabled] = useState(storedSoundPreference)
  const wantsSound = useRef(enabled)
  const engine = useRef<ReturnType<typeof createSoundEngine> | null>(null)
  const pendingResume = useRef<Promise<void> | null>(null)

  const close = useCallback(() => {
    const current = engine.current
    engine.current = null
    pendingResume.current = null
    if (current) void current.context.close().catch(() => undefined)
  }, [])

  const unlock = useCallback(() => {
    if (!wantsSound.current || document.hidden) return
    const Context = window.AudioContext
      ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!Context) return
    try {
      const { context } = engine.current ??= createSoundEngine(Context)
      if (context.state === 'running') return
      const resume = context.resume().catch(() => undefined)
      pendingResume.current = resume
      void resume.then(() => {
        if (pendingResume.current === resume) pendingResume.current = null
      })
    } catch {
      // Audio support is optional.
    }
  }, [])

  const changeSound = useCallback((value: boolean) => {
    wantsSound.current = value
    setEnabled(value)
    try {
      window.localStorage.setItem(SOUND_STORAGE_KEY, value ? 'on' : 'off')
    } catch {
      // The preference still applies in this tab.
    }
    if (value) unlock()
    else close()
  }, [close, unlock])

  useEffect(() => {
    if (!enabled) return
    const onVisibility = () => { if (document.hidden) close() }
    window.addEventListener('click', unlock, true)
    window.addEventListener('keydown', unlock, true)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('click', unlock, true)
      window.removeEventListener('keydown', unlock, true)
      document.removeEventListener('visibilitychange', onVisibility)
      close()
    }
  }, [close, enabled, unlock])

  const play = useCallback((cue?: TableCue) => {
    const current = engine.current
    if (!cue || !wantsSound.current || document.hidden || !current) return
    const playIfReady = () => {
      if (engine.current !== current || !wantsSound.current || document.hidden || current.context.state !== 'running') return
      try {
        playVoices(current, cue)
      } catch {
        // An audio failure must never interrupt a confirmed action.
      }
    }
    if (current.context.state === 'running') playIfReady()
    else if (pendingResume.current) void pendingResume.current.then(playIfReady)
  }, [])

  return { enabled, changeSound, play }
}
