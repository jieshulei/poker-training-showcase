import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import release from '../../backend/app/release.json'
import { useTable } from './useTable'
import { useTableSound } from './useTableSound'
import { isSkin, loadTableSkin, loadTableAppearance, saveTableAppearance, type TableAppearance } from './tableAppearance'
import { playbackView } from './tablePlayback'
import { resolveTeachingAction } from './teachingAction'
import { chip, facingWager, splitSeatName } from './format'
import { Header } from './components/Header'
import { actionLabel, positionLabel } from './turnRead'
import { PlayerView } from './components/PlayerView'
import { PokerTable } from './components/PokerTable'
import { ActionBar } from './components/ActionBar'
import { Coach } from './components/Coach'
import { DecisionFacts } from './components/DecisionFacts'
import { Settlement } from './components/Settlement'
import { RevealedHands } from './components/RevealedHands'
import { Review } from './components/Review'
import { SessionPanel } from './components/SessionPanel'
import { HandLog } from './components/HandLog'
import { SettingsSheet } from './components/SettingsSheet'
import { DEFAULT_STYLE, styleName, TableStylePicker } from './components/TableStylePicker'
import { Notice, WaitingStrip } from './components/Feedback'
import { OpponentNoteDialog, SavedDecisions } from './components/TableStudy'

const mobileHandLog = window.matchMedia('(max-width: 899px)')
const expandedHandLog = window.matchMedia('(min-width: 1200px) and (min-height: 800px)')

function subscribeToHandLogLayout(onChange: () => void) {
  mobileHandLog.addEventListener('change', onChange)
  expandedHandLog.addEventListener('change', onChange)
  return () => {
    mobileHandLog.removeEventListener('change', onChange)
    expandedHandLog.removeEventListener('change', onChange)
  }
}

function getHandLogLayout() {
  if (mobileHandLog.matches) return 'table'
  return expandedHandLog.matches ? 'expanded' : 'collapsed'
}

export default function App() {
  const sound = useTableSound()
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [appearance, setAppearance] = useState(loadTableAppearance)
  const [skin, setSkin] = useState(loadTableSkin)
  const immersive = appearance === 'lounge'
  const playerView = immersive || appearance === 'focus'
  const tableState = useTable(sound.play, playerView)
  const Board = playerView ? PlayerView : PokerTable
  const [entered, setEntered] = useState(false)
  const [choosingStyle, setChoosingStyle] = useState(false)
  const [style, setStyle] = useState(DEFAULT_STYLE)
  const [noting, setNoting] = useState<string | null>(null)
  const [recallOpen, setRecallOpen] = useState(false)
  const [logOpen, setLogOpen] = useState<boolean>()
  const logLayout = useSyncExternalStore(subscribeToHandLogLayout, getHandLogLayout)
  const closeSettings = useCallback(() => setSettingsOpen(false), [])
  const { table, hero, heroTurn, busy, blocked, pending, notice, playback } = tableState
  const foldedResult = Boolean(table?.terminal && hero?.isFolded)
  const isPlaying = playback !== null
  const settled = Boolean(table?.terminal)
  const handId = table?.hand_id
  const hasSavedTable = table?.awaiting_setup === false && table.session_persistent === true
  const showingSetup = !entered && Boolean(table?.awaiting_setup || hasSavedTable)
  const displayedHand = useRef<string>(undefined)
  useLayoutEffect(() => {
    document.documentElement.dataset.tableAppearance = appearance
  }, [appearance])
  function changeAppearance(value: TableAppearance) {
    setAppearance(value)
    const selectedSkin = isSkin(value) ? value : skin
    setSkin(selectedSkin)
    saveTableAppearance(value, selectedSkin)
  }
  useLayoutEffect(() => {
    if (showingSetup || !handId) return
    const previous = displayedHand.current
    displayedHand.current = handId
    if (previous && previous !== handId && !settled) {
      document.querySelector('.topbar')?.scrollIntoView?.({ block: 'nearest' })
    }
  }, [showingSetup, handId, settled])

  useEffect(() => {
    if (showingSetup || !settled) return
    if (!isPlaying) {
      document.querySelector('.settlement')?.scrollIntoView?.({ block: 'nearest' })
    } else if (foldedResult) {
      document.querySelector('.table-stage, .stage')?.scrollIntoView?.({ block: 'start' })
    }
  }, [showingSetup, settled, foldedResult, isPlaying, handId])

  if (tableState.loading) {
    return (
      <main className="boot" aria-live="polite">
        <div className="boot__card">
          <span className="boot__pip" aria-hidden="true">♠</span>
          <h1>正在铺开牌桌</h1>
          <p>读取本地训练状态…</p>
        </div>
      </main>
    )
  }

  if (!table) {
    return (
      <main className="boot">
        <div className="boot__card">
          <span className="boot__pip" aria-hidden="true">♠</span>
          <h1>连不上本地训练桌</h1>
          <p>{tableState.offline ?? '暂无牌局数据。'}</p>
          <button type="button" className="btn btn--primary" onClick={() => { void tableState.load() }}>重试连接</button>
        </div>
      </main>
    )
  }

  if (showingSetup) {
    return (
      <main className="boot boot--setup">
        <section className="boot__card setup-card">
          <span className="boot__pip" aria-hidden="true">♠</span>
          <h1>牌桌手记</h1>
          <p>{hasSavedTable
            ? `${table.player_count ?? table.seats.length} 人 · ${styleName(table.table_style)} · 已保存牌局`
            : '德州练习 · 默认九人混合桌'}</p>
          {choosingStyle && <TableStylePicker value={style} disabled={blocked} onChange={setStyle} />}
          {choosingStyle && hasSavedTable && (
            <p className="setup-card__warning">开新桌会清空当前手牌、本次训练统计和筹码。继续上次牌局可保留进度。</p>
          )}
          {!choosingStyle && <p className="entry-guide">遇到难题可开启教学，结算后可复盘。</p>}
          <div className="setup-card__actions">
            {hasSavedTable && !choosingStyle ? (
              <button className="btn btn--primary" type="button" disabled={blocked} onClick={() => setEntered(true)}>
                继续上次牌局
              </button>
            ) : (
              <button className="btn btn--primary" type="button" disabled={blocked} onClick={async () => {
                if (await tableState.openStyledTable(table.player_count ?? table.seats.length, style)) setEntered(true)
              }}>
                {pending === 'seats' ? '正在开桌…' : hasSavedTable ? '确认开新桌' : '开始练习'}
              </button>
            )}
            <button className="btn" type="button" disabled={busy}
              onClick={() => { setStyle(table.table_style ?? DEFAULT_STYLE); setChoosingStyle(!choosingStyle) }}>
              {choosingStyle ? '取消' : '选择桌风'}
            </button>
          </div>
          {notice && <Notice title={notice.title} message={notice.message} pending={pending === 'refresh'}
            onRefresh={() => { void tableState.refresh() }} onReload={() => location.reload()} />}
          {import.meta.env.PROD && <small data-release-version>版本 {release.version}</small>}
        </section>
      </main>
    )
  }

  const frame = playback ? playbackView(playback, table) : null
  const visibleTable = frame?.table ?? table
  const teachingMode = table.settings?.teaching_mode ?? false
  const handLog = <HandLog table={visibleTable} open={logOpen ?? ((!playerView && logLayout === 'expanded') || (appearance === 'club' && logLayout !== 'table' && !teachingMode))} onOpenChange={setLogOpen} />

  const advice = table.teaching_advice
  const noteSeat = table.seats.find(seat => seat.id === noting)
  const reviewFirst = table.terminal && table.review_cards_revealed === false
  const review = table.terminal && (table.review || reviewFirst || table.seats.some(seat => seat.cards?.length === 2)) && <>
    {table.review && <Review review={table.review} comparison={teachingMode && table.settings?.independent_practice === true}
      onRecall={table.study?.decisions.length ? () => setRecallOpen(true) : undefined} />}
    {reviewFirst && (
      <button type="button" className="btn review-reveal" disabled={blocked || settingsOpen}
        onClick={() => { void tableState.revealReview() }}>揭开对手底牌</button>
    )}
    {(!reviewFirst || table.seats.some(seat => !seat.isHero && seat.cards?.length === 2)) && <RevealedHands table={table} />}
    {notice && <p role="alert">{notice.message} 返回结算后可重新读取牌桌。</p>}
  </>
  const wager = !frame && heroTurn ? facingWager(table) : undefined
  const priceSource = wager?.seat.position
    ? `${wager.seat.position} ${wager.action.all_in ? '全下' : wager.action.action}${wager.action.amount != null ? `${wager.action.action === '下注' ? ' ' : '至 '}${chip(wager.action.amount)}` : ''}`
    : undefined
  const suggested = teachingMode && heroTurn && !table.terminal
    ? resolveTeachingAction(advice, table.legal_actions)
    : null
  const choosingAction = !frame && heroTurn && !table.terminal
  const controls = choosingAction ? (
    <ActionBar
      actions={table.legal_actions}
      disabled={blocked || settingsOpen || noting !== null}
      suspended={recallOpen}
      onOpenRecall={table.study?.decisions.length ? () => setRecallOpen(true) : undefined}
      pot={table.pot}
      streetPutIn={hero?.bet ?? 0}
      hero={hero}
      heroCards={table.hero_cards}
      board={table.community_cards}
      club={appearance === 'club'}
      playersToAct={table.players_to_act_after_hero}
      behindPositions={table.positions_to_act_after_hero}
      preflop={table.street === '翻牌前'}
      opening={table.table_style?.opening}
      currentPrice={wager?.action.amount}
      priceSource={priceSource}
      priceCallers={table.current_price_callers}
      onMark={table.study ? () => { void tableState.updateStudy({ operation: 'mark' }) } : undefined}
      marked={table.study?.marked}
      onAction={(type, amount) => { void tableState.act(type, amount) }}
    />
  ) : null
  const settlement = !frame && table.terminal && table.result ? (
    <Settlement
      key={table.hand_id}
      result={table.result}
      seats={table.seats}
      refunds={table.refunds}
      heroFolded={Boolean(hero?.isFolded)}
      handId={table.hand_id}
      busted={tableState.busted}
      pending={pending === 'hand' || pending === 'rebuy'}
      blocked={blocked || settingsOpen}
      onWatchFold={tableState.watchFoldReplay}
      onNext={() => { void tableState.startHand() }}
      review={review || undefined}
    />
  ) : null

  const archives = (
    <section className={playerView ? 'archives' : 'rail'} aria-label="训练记录">
            {playerView && handLog}
            {table.study && <SavedDecisions entries={table.study.decisions} disabled={blocked || settingsOpen}
              open={recallOpen} onOpen={() => setRecallOpen(true)} onClose={() => setRecallOpen(false)}
              failed={notice !== null} saving={pending === 'study'}
              update={request => { void tableState.updateStudy(request) }} />}
            <SessionPanel table={visibleTable} />
          </section>
  )
  return (
    <div className={`app${!frame && table.terminal ? ' app--settled' : ''}`}>
      <Header
        appearance={appearance}
        table={table}
        pending={pending}
        unconfirmed={notice !== null}
        busy={busy}
        onToggleTeaching={enabled => tableState.updateSettings({ teaching_mode: enabled })}
        onNewHand={tableState.startHand}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      {notice && (
        <Notice
          title={notice.title}
          message={notice.message}
          pending={pending === 'refresh'}
          onRefresh={() => { void tableState.refresh() }}
          onReload={() => location.reload()}
        />
      )}

      <div className={playerView ? 'arena' : 'shell'}>
        <main className={playerView ? 'match' : 'main'}>
          <Board
            immersive={immersive}
            status={notice ? '操作待确认' : pending === 'action' ? '正在提交行动' : pending === 'hand' ? '正在发新牌' : undefined}
            table={visibleTable}
            onNote={table.study && !blocked && !settingsOpen ? setNoting : undefined}
            onReveal={!frame && table.terminal ? tableState.revealReview : undefined}
            revealDisabled={blocked || settingsOpen || noting !== null || recallOpen}
            heroTurn={choosingAction}
            actionLine={logLayout === 'table' ? handLog : undefined}
            presentation={frame ? {
              focus: frame.focus,
              thinking: frame.thinking,
              step: frame.step,
              showHands: frame.showHands,
              returnsToDecision: heroTurn,
              result: table.result,
              onSkip: tableState.skipPlayback,
              folded: foldedResult,
            } : undefined}
          />

        </main>

        <aside className={playerView ? 'console' : 'decision'} aria-label="决策台">
          <div className={playerView ? 'moves' : 'decision__work'}>
            {playerView && frame && <section className="following" aria-label="行动播放">
              <h2>{foldedResult ? '弃牌后回看' : '本轮行动'}</h2>
              <p>你 · {positionLabel(hero?.position)}</p>
              <ol>{visibleTable.actions.slice(-4).map((move,i)=><li key={i}>{move.street}　{actionLabel(visibleTable, move)}</li>)}</ol>
            </section>}
            {controls ?? settlement}
            {!frame && table.terminal && !table.result && review}
            {!frame && !table.terminal && !heroTurn && <WaitingStrip table={table} />}
          </div>
          <div className={playerView ? 'support' : 'decision__side'}>
            {appearance === 'club' && choosingAction && !teachingMode && (
              <div className="table-read">
                <h2>本轮局势</h2>
                <div><strong>{table.seats.filter(seat => !seat.isFolded).length} 人</strong>还在牌局中</div>
                <p>{priceSource ?? (table.legal_actions.some(a => a.type === 'check') ? '你可以免费过牌' : '轮到你行动')}</p>
                <p>{table.positions_to_act_after_hero?.length
                  ? '身后待行动 · ' + table.positions_to_act_after_hero.join('、')
                  : table.players_to_act_after_hero === 0 ? '你是当前队列的最后一位' : ''}</p>
                <details><summary>怎么看跟注门槛？</summary>
                  <p>用需补金额除以跟注后的总池。它只反映当前价格，和你手牌的实际胜率是两回事。后续加注、边池都会影响判断。</p>
                </details>
              </div>
            )}
            {!playerView && logLayout !== 'table' && handLog}
            {choosingAction && teachingMode && (advice || table.practice) && (
              <div className="learning-panel">
                {table.practice && (
                  <section className="coach coach--practice" aria-label="独立练习" aria-live="polite">
                    <div className="coach__main">
                      <h2>先想一步</h2>
                      <p>{table.practice.question}</p>
                    </div>
                    {table.practice.hint && <DecisionFacts facts={table.practice.hint} />}
                    {(!table.practice.hint || !advice) && (
                      <div className="practice-actions">
                        {!table.practice.hint && <button type="button" className="btn" disabled={blocked || settingsOpen}
                          onClick={() => { void tableState.openCoach('hint') }}>看提示</button>}
                        {!advice && <button type="button" className="btn" disabled={blocked || settingsOpen}
                          onClick={() => { void tableState.openCoach('answer') }}>看答案</button>}
                      </div>
                    )}
                  </section>
                )}
                {advice && <Coach
                  key={table.table_version ?? table.actions.length}
                  advice={advice}
                  confirmAllIn={Boolean(suggested && table.legal_actions.some(action => action.type === suggested.type
                    && action.all_in && (action.type === 'call' || suggested.amount === action.max)))}
                  suggested={suggested}
                  locked={blocked || settingsOpen || noting !== null || recallOpen}
                  lockedReason={notice
                    ? '上次行动结果尚未确认，重新读取牌桌后再使用建议。'
                    : pending ? '正在处理上一项请求，完成后即可使用建议。' : undefined}
                  busy={pending === 'action'}
                  onApply={() => { if (suggested) void tableState.act(suggested.type, suggested.amount, Boolean(table.table_style)) }}
                />}
              </div>
            )}
          </div>

          {!playerView && archives}
        </aside>
        {playerView && archives}
      </div>

      <footer className="foot">
        <span>牌桌手记 · 训练桌预览版{import.meta.env.PROD && <> · <span data-release-version>版本 {release.version}</span></>}</span>
        <span>无联网牌局、无真钱 · 教学与复盘为范围模型估计</span>
      </footer>

      {noteSeat && table.study && <OpponentNoteDialog key={noteSeat.id} name={splitSeatName(noteSeat.name).short}
        note={table.study.notes[noteSeat.id]} busy={busy}
        onClose={() => setNoting(null)}
        onSave={async text => {
          await tableState.updateStudy({ operation: 'note', seat: noteSeat.id, text })
          setNoting(null)
        }} />}
      <SettingsSheet
        open={settingsOpen}
        table={table}
        busy={busy}
        unconfirmed={notice !== null}
        onClose={closeSettings}
        onSettings={tableState.updateSettings}
        onSeats={tableState.changeSeats}
        onStyle={tableState.openStyledTable}
        onReset={tableState.resetSession}
        onRebuy={tableState.rebuy}
        actionPace={{ value: tableState.actionPace, onChange: tableState.changeActionPace }}
        sound={{ enabled: sound.enabled, onChange: sound.changeSound }}
        appearance={{ value: appearance, skin, onChange: changeAppearance }}
      />
    </div>
  )
}
