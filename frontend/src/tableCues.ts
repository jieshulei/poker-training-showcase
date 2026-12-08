import { playbackStreet, type TablePlayback } from './tablePlayback'
import type { Action, TableView } from './types'

export type TableCue = 'deal' | 'fold' | 'check' | 'chips' | 'shove' | 'award'

export function actionCue(action?: Action): TableCue | undefined {
  if (action?.all_in) return 'shove'
  switch (action?.action) {
    case '弃牌': return 'fold'
    case '过牌': return 'check'
    case '跟注':
    case '下注':
    case '加注': return 'chips'
  }
}

export function playbackCue(playback: TablePlayback, after: TableView): TableCue | undefined {
  const { before, cursor, steps } = playback
  const step = steps[cursor]
  if (step.kind === 'deal' || step.kind === 'award') return step.kind
  if (step.kind === 'refund') return 'chips'
  if (step.kind !== 'action' && step.kind !== 'think') return

  const cue = step.kind === 'action' ? actionCue(after.actions[step.index]) : undefined
  const previousStreet = cursor > 0 ? playbackStreet(playback, after, cursor - 1) : before.street
  if (cue !== 'shove' && playbackStreet(playback, after) !== previousStreet) return 'deal'
  return cue
}

export function snapshotCue(before: TableView, after: TableView, playback?: TablePlayback): TableCue | undefined {
  if (!before.terminal && after.terminal) {
    return playback?.steps.some(step => step.kind === 'award') ? undefined : 'award'
  }
  const streetShown = playback ? playbackStreet(playback, after) : before.street
  if (after.community_cards.length > before.community_cards.length && after.street !== streetShown) return 'deal'
}
