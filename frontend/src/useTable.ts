import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from './api'
import { browserPlay } from './browser/transport'
import { trialPlay } from './trial/transport'
import type { ActionKind, StudyUpdate, TableStyle, TableView, TrainingSettings } from './types'
import { PACE_STORAGE_KEY, startPlayback, type ActionPace, type TablePlayback } from './tablePlayback'
import { actionCue, playbackCue, snapshotCue, type TableCue } from './tableCues'

export type PendingKind = 'action' | 'hand' | 'rebuy' | 'seats' | 'settings' | 'reset' | 'refresh' | 'coach' | 'reveal' | 'study'

export interface Notice {
  title: string
  message: string
}

/** Duck-typed so the mocked api in component tests needs no extra exports. */
function isStaleTable(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && (error as { code?: unknown }).code === 'stale_table')
}

const STALE_NOTICE: Notice = {
  title: '牌桌已在别处更新，本次操作未执行',
  message: '另一个标签或上一次请求已改变牌桌状态，本次基于旧快照的变更被拒绝。为避免错下注，操作已暂停；请先重新读取牌桌，再继续。',
}

function initialActionPace(): ActionPace {
  try {
    const saved = window.localStorage.getItem(PACE_STORAGE_KEY)
    return saved === 'fast' || saved === 'thinking' ? saved : 'standard'
  } catch {
    return 'standard'
  }
}

function canAnimate() {
  return !document.hidden && !window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/**
 * Owns the authoritative table snapshot and serialises every request with a
 * side effect. A lost response never means "nothing happened": the old
 * snapshot stays on screen, every control is locked, and only a fresh GET can
 * clear the uncertainty.
 */
export function useTable(playSound: (cue?: TableCue) => void, preview?: TableView, engineReady = true) {
  const [table, setTable] = useState<TableView | null>(preview ?? null)
  const [loading, setLoading] = useState(!preview)
  const [offline, setOffline] = useState<string | null>(null)
  const [pending, setPending] = useState<PendingKind | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [playback, setPlayback] = useState<TablePlayback | null>(null)
  const [foldReplay, setFoldReplay] = useState<TablePlayback | null>(null)
  const [actionPace, setActionPace] = useState(initialActionPace)
  const confirmed = useRef<TableView | null>(null)
  const playing = useRef(false)
  const inFlight = useRef(false)
  const unconfirmed = useRef(false)

  const changeActionPace = useCallback((pace: ActionPace) => {
    setActionPace(pace)
    try {
      window.localStorage.setItem(PACE_STORAGE_KEY, pace)
    } catch {
      // The preference still applies in this tab when storage is unavailable.
    }
  }, [])

  const skipPlayback = useCallback(() => {
    playing.current = false
    setPlayback(null)
  }, [])

  const watchFoldReplay = useCallback(() => {
    if (!foldReplay || inFlight.current || playing.current || unconfirmed.current || !canAnimate()) return
    playing.current = true
    setPlayback(foldReplay)
  }, [foldReplay])

  useEffect(() => {
    if (!playback) return
    const snapshot = confirmed.current
    if (snapshot) playSound(playbackCue(playback, snapshot))
    const timer = window.setTimeout(() => {
      if (!playing.current) return
      if (playback.cursor + 1 < playback.steps.length) {
        setPlayback({ ...playback, cursor: playback.cursor + 1 })
      } else {
        if (snapshot) playSound(snapshotCue(playback.before, snapshot, playback))
        skipPlayback()
      }
    }, playback.steps[playback.cursor].duration)
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') skipPlayback() }
    const onHidden = () => { if (document.hidden) skipPlayback() }
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    const onMotion = (event: MediaQueryListEvent) => { if (event.matches) skipPlayback() }
    window.addEventListener('keydown', onKey)
    document.addEventListener('visibilitychange', onHidden)
    motion.addEventListener('change', onMotion)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('keydown', onKey)
      document.removeEventListener('visibilitychange', onHidden)
      motion.removeEventListener('change', onMotion)
    }
  }, [playSound, playback, skipPlayback])

  const load = useCallback(async () => {
    if (!engineReady) return
    if (!preview) setLoading(true)
    setOffline(null)
    try {
      const snapshot = await api.table()
      confirmed.current = snapshot
      setTable(snapshot)
    } catch {
      if (preview) setTable(null)
      setOffline(trialPlay ? '刷新本页后可重开这手牌。'
        : browserPlay ? '检查网络后，可重新读取这桌牌。' : '无法连接本地训练桌。请确认后端服务已启动，然后重试。')
    } finally {
      setLoading(false)
    }
  }, [engineReady, preview])

  useEffect(() => { void load() }, [load])

  const run = useCallback(async (
    kind: PendingKind,
    operation: () => Promise<TableView>,
    failure: Notice,
  ) => {
    if (!engineReady || !confirmed.current || inFlight.current || playing.current || (unconfirmed.current && kind !== 'refresh')) return false
    inFlight.current = true
    setPending(kind)
    try {
      const snapshot = await operation()
      const previous = confirmed.current
      const clickedAction = previous ? snapshot.actions[previous.actions.length] : undefined
      const folded = kind === 'action' && snapshot.terminal && clickedAction?.action === '弃牌'
        && snapshot.seats.some(seat => seat.isHero && seat.isFolded)
      const replayPace = folded && actionPace === 'fast' ? 'standard' : actionPace
      const timeline = kind === 'action' && canAnimate() ? startPlayback(previous, snapshot, replayPace) : null
      const sequence = folded || trialPlay ? null : timeline
      if (kind === 'action') {
        setFoldReplay(folded ? timeline : null)
      } else if (kind === 'hand' || kind === 'rebuy' || kind === 'seats' || kind === 'refresh'
        || snapshot.hand_id !== previous?.hand_id) {
        setFoldReplay(null)
      }
      confirmed.current = snapshot
      playing.current = sequence !== null
      setPlayback(sequence)
      setTable(snapshot)
      unconfirmed.current = false
      setNotice(null)
      if (kind === 'action' && previous) {
        const actionIndex = previous.actions.length
        const firstStep = sequence?.steps[0]
        if (!sequence) playSound(snapshotCue(previous, snapshot) ?? actionCue(clickedAction))
        else if (firstStep?.kind !== 'action' || firstStep.index !== actionIndex) {
          playSound(actionCue(clickedAction))
        }
      } else if (kind === 'hand' || kind === 'rebuy' || kind === 'seats') {
        playSound('deal')
      }
      return true
    } catch (error) {
      // Any failed write is unconfirmed: the backend may already have applied
      // it. A stale 409 is a distinct, explicit rejection; both paths lock
      // the table until an authoritative GET succeeds. Never auto-retry.
      unconfirmed.current = true
      setNotice(isStaleTable(error) ? STALE_NOTICE : failure)
      return false
    } finally {
      inFlight.current = false
      setPending(null)
    }
  }, [playSound, actionPace, engineReady])

  const act = useCallback((type: ActionKind, amount?: number, viaCoach = false) =>
    run('action', () => viaCoach ? api.action(type, amount, true) : api.action(type, amount), {
      title: '这次行动没有收到确认',
      message: '牌局可能已经推进。为避免重复下注，行动已暂停；请先重新读取牌桌，再继续。',
    }), [run])

  const changeSeats = useCallback((count: number) =>
    run('seats', () => api.newTable(count), {
      title: '重开牌桌没有收到确认',
      message: '人数和筹码可能已经改变。请先重新读取牌桌，确认当前状态。',
    }), [run])

  const openStyledTable = useCallback((count: number, style: TableStyle) =>
    run('seats', () => api.newTable(count, style), {
      title: '开桌没有收到确认',
      message: '请先重新读取牌桌，确认当前桌风和牌局。',
    }), [run])

  const openCoach = useCallback((kind: 'hint' | 'answer') =>
    run('coach', () => api.openCoach(kind), {
      title: '教练请求没有收到确认',
      message: '请先重新读取牌桌，恢复本次决策。',
    }), [run])

  const updateStudy = useCallback((update: StudyUpdate) =>
    run('study', () => api.study(update), {
      title: '训练记录没有收到确认',
      message: '请先重新读取牌桌，核对记录后再继续。',
    }), [run])

  const revealReview = useCallback((seatId?: string) =>
    run('reveal', () => api.revealReview(seatId), {
      title: '揭牌没有收到确认',
      message: '重新读取牌桌后可继续复盘。',
    }), [run])

  const updateSettings = useCallback((patch: Partial<TrainingSettings>) =>
    run('settings', () => api.settings(patch), {
      title: '设置没有收到确认',
      message: '设置可能已经生效。请先重新读取牌桌，确认当前设置与牌局。',
    }), [run])

  const resetSession = useCallback(() =>
    run('reset', () => api.resetSession(), {
      title: '重置统计没有收到确认',
      message: '统计可能已经清空。请先重新读取牌桌，确认当前状态。',
    }), [run])

  const rebuy = useCallback(() =>
    run('rebuy', () => api.rebuy(), {
      title: '补码没有收到确认',
      message: '筹码与手牌可能已经变化。请先重新读取牌桌，确认当前状态。',
    }), [run])

  const startHand = useCallback(() => {
    const hero = table?.seats.find(seat => seat.isHero)
    const busted = Boolean(table?.terminal && hero?.stack === 0)
    return busted
      ? run('rebuy', () => api.rebuy(), {
        title: '补码没有收到确认',
        message: '筹码与手牌可能已经变化。请先重新读取牌桌，确认当前状态。',
      })
      : run('hand', () => api.newTable(), {
        title: '新一手没有收到确认',
        message: '牌局可能已经开始。请先重新读取牌桌，确认当前状态。',
      })
  }, [run, table])

  const refresh = useCallback(() =>
    run('refresh', () => api.table(), {
      title: '仍然无法读取牌桌',
      message: trialPlay ? '刷新本页后可从同一手的翻牌前重新开始。' : '本地服务可能未运行或正在重启。修好后再次读取，确认牌局再继续。',
    }), [run])

  const hero = table?.seats.find(seat => seat.isHero)
  const heroTurn = Boolean(table && !table.terminal && table.current_actor === table.hero_id)
  const busted = Boolean(table?.terminal && hero?.stack === 0)
  const busy = !engineReady || (Boolean(preview) && !confirmed.current) || pending !== null || playback !== null
  const blocked = busy || notice !== null

  return {
    table, loading, offline, pending, notice, hero, heroTurn, busted, busy, blocked, playback,
    actionPace, changeActionPace,
    load, act, startHand, changeSeats, openStyledTable, openCoach, revealReview, updateSettings, resetSession, rebuy, refresh,
    skipPlayback, watchFoldReplay: foldReplay ? watchFoldReplay : undefined, updateStudy,
  }
}
