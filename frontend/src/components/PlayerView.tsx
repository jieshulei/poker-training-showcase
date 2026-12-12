
import type { CSSProperties } from 'react'
import { actionLabel, arcSeat, positionLabel, turnLabel } from '../turnRead'
import type { Action, HandResult, TableView } from '../types'
import { actionText, chip, facingWager, seatIsWinner, splitSeatName } from '../format'
import type { PlaybackStep } from '../tablePlayback'
import { madeHand } from '../madeHand'
import portraits from '../assets/table-regulars.png'

function Face({value}: {value?:string}) {
  if (!value) return <span className="empty" aria-label="未发牌" />
  const suit = value.slice(-1)
  return <span className={'face ' + ('♦♥'.includes(suit) ? 'red' : '')} aria-label={value}>
    <b>{value.slice(0,-1).replace('T','10')}</b><i>{suit}</i><em>{suit}</em>
  </span>
}

function Chips() {
  return <svg className="tokens" aria-hidden="true" viewBox="0 0 116 76">
    {[[30,48,5,'#8d86ff','#484491'],[80,41,7,'#befe65','#58822c'],[56,62,3,'#f5f4ff','#8687ab']].map(([x,y,n,color,rim]) =>
      <g key={x} transform={'translate('+x+' '+y+')'}>
        {Array.from({length:Number(n)},(_,i)=><g key={i} transform={'translate(0 '+(-i*5)+')'}>
          <ellipse rx="24" ry="10" cy="4" fill={String(rim)} stroke="#13132e"/>
          <path d="M-20 6v4M-7 10v4M8 10v4M20 6v4" stroke="#f3f5ff" strokeWidth="4"/>
          <ellipse rx="24" ry="10" fill={String(color)} stroke="#13132e"/>
          <ellipse rx="19" ry="7.5" fill="none" stroke={String(rim)} strokeWidth="3" strokeDasharray="6 5"/>
          <ellipse rx="13" ry="5.5" fill="none" stroke={String(rim)}/>
        </g>)}
      </g>)}
  </svg>
}

export function PlayerView({ immersive, status, table, heroTurn, presentation, onNote, onReveal, revealDisabled }: {
  immersive?: boolean
  status?: string
  table: TableView
  onNote?: (seat: string) => void
  onReveal?: (seat: string) => void
  revealDisabled?: boolean
  heroTurn: boolean

  presentation?: {
    focus?: Action
    thinking?: { seatId: string; actor: string }
    step: PlaybackStep
    showHands: boolean
    returnsToDecision?: boolean
    folded?: boolean
    result?: HandResult | null
    onSkip: () => void
  }
}) {
  const hero = table.seats.find(s=>s.isHero)
  const opponents = table.seats.filter(s=>!s.isHero)
  const hand = table.hero_cards ?? hero?.cards ?? []
  const latest = new Map(table.actions.filter(a=>(a.street ?? table.street)===table.street)
    .map(a=>[splitSeatName(a.actor).short,a]))
  const price = heroTurn ? facingWager(table) : null
  const step = presentation?.step
  const focus = presentation?.focus
  const showdown = table.terminal && !presentation
  const pot = showdown && table.result ? table.result.pot : table.pot
  const who = presentation?.thinking?.seatId ?? (!presentation ? table.current_actor : undefined)
  const last = table.actions.at(-1)
  const info = status ? status
    : step?.kind === 'deal' ? '发' + step.street
    : step?.kind === 'refund' ? '退回未匹配筹码'
    : step?.kind === 'award' ? '分配底池'
    : step?.kind === 'showdown' ? '摊牌'
    : turnLabel(table,focus,who)
  return <>
    <section className="roster" aria-label="对手座次">
      <h2>对手 <small>{opponents.filter(s=>!s.isFolded).length} / {opponents.length} 在局</small></h2>
      <div className="players">
      {opponents.map((s,i)=>{
        const name=splitSeatName(s.name).short
        const move=latest.get(name)
        const win=seatIsWinner(s,table.result?.winners)
        const canReveal=showdown && onReveal && !s.cards?.length
        const face=Number(s.id.split('-').at(-1) || i+1)-1
        const here = !status && who === s.id && !showdown
        const spot = arcSeat(i,opponents.length)
        const state=here ? '行动中' : s.isFolded ? '已弃牌' : win ? '赢得底池' : showdown ? '已结算' : s.stack===0 || move?.all_in ? '全下' + (s.bet ? ' '+chip(s.bet) : '') :
          move ? actionText(move) : s.bet ? '盲注 '+chip(s.bet) : '待行动'
        return <div key={s.id} data-seat={s.id} data-turn={here?'acting':focus?.seat_id===s.id?'last':undefined}
          style={{'--x':spot.x+'%','--y':spot.y+'%'} as CSSProperties}
          className={'player'+(s.isFolded?' out':'')+(s.id===price?.seat.id || win ? ' highlight':'')}>
          {s.isDealer && <span className="dealer-chip" aria-label="庄家按钮">D</span>}
          {immersive && !showdown && s.bet>0 && <span className="wager-stack" aria-hidden="true">
            {Array.from({length:Math.min(5,Math.ceil(Math.log2(1+s.bet/100)))},(_,j)=><i key={j} />)}
          </span>}
          <button className="portrait" style={{backgroundImage:'url('+portraits+')',backgroundPosition:(face%4*100/3)+'% '+(face>=4?100:0)+'%'}}
            disabled={!canReveal || revealDisabled} aria-label={canReveal?'查看 '+name+' 的底牌':name} onClick={()=>onReveal?.(s.id)}/>
          <button className="person" disabled={!onNote} onClick={()=>onNote?.(s.id)} title={name+' · '+chip(s.stack)+' · 记录观察'}>
            <b>{s.position}{table.study?.notes[s.id] && ' •'}</b><span>{name}</span><small>{chip(s.stack)}</small>
          </button>
          <div className="move">{(showdown || presentation?.showHands) && s.cards?.length===2 ?
            <span className="revealed">{s.cards.map(card=><Face key={card} value={card}/>)}</span>:state}</div>
        </div>
      })}
      </div>
    </section>
    <section className="stage" aria-label="牌桌" data-turn={status ? 'busy' : heroTurn ? 'hero' : showdown ? 'done' : 'watch'}>
      <ol className="streets">{['翻牌前','翻牌','转牌','河牌'].map((s,i)=>
        <li key={s} aria-current={i===Math.max(0,table.community_cards.length-2)?'step':undefined}>{s}</li>)}</ol>
      <div className="pool"><Chips/><div><small>{showdown?'结算总池':'当前底池'}</small>
        <strong>{chip(pot).split(' ')[0]} <em>bb</em></strong></div></div>
      <div className="community" aria-label="公共牌">{Array.from({length:5},(_,i)=><Face key={i} value={table.community_cards[i]}/>)}</div>
      <div className="cue" role="status"><strong>{info}</strong>
        {heroTurn && !status && last && <span className="last-move">上一步 · {last.street && last.street!==table.street ? last.street+' ' : ''}{actionLabel(table,last)}</span>}
        {presentation && <button onClick={presentation.onSkip}>{presentation.folded?'返回结算':'跳过动画'}</button>}
        {showdown && onReveal && opponents.some(s=>!s.cards?.length) && <span>点头像看底牌</span>}</div>
      <div className="pocket">
        <div className="fan" key={table.hand_id}>{hand.map(card=><Face value={card} key={card}/>)}</div>
        <div className="my-hand"><span className="your-seat">{hero?.isDealer && <b aria-label="庄家按钮">D</b>}你 · {positionLabel(hero?.position)}</span>
          <strong>{madeHand(hand,table.community_cards)}</strong>
          <small>剩余 {chip(hero?.stack ?? 0)}{hero?.bet ? ' · 已投 '+chip(hero.bet):''}</small></div>
      </div>
    </section>
  </>
}
