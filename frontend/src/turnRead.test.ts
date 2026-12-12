import {describe,it,expect} from 'vitest'
import type {TableView} from './types'
import {openingPlayback,playbackView,withSeatCues,startPlayback} from './tablePlayback'
import {arcSeat,positionLabel,turnLabel} from './turnRead'

const deal:TableView={
  street:'翻牌前', hand_id:'hand-2', hero_id:'hero', current_actor:'hero',
  pot:700,community_cards:[],hero_cards:['A♠','K♠'],legal_actions:[{type:'call',amount:550}],
  seats:[
    {id:'hero',isHero:true,stack:20000,bet:0,name:'你',position:'CO'},
    {id:'bot-1',stack:19950,bet:50,name:'Bot 1',position:'SB'},
    {id:'bot-2',stack:19900,bet:100,name:'Bot 2',position:'BB'},
    {id:'bot-3',stack:19450,bet:550,name:'Bot 3',position:'UTG'},
    {id:'bot-4',stack:20000,bet:0,name:'Bot 4',position:'HJ',isFolded:true},
  ],
  actions:[
    {action:'加注',seat_id:'bot-3',actor:'Bot 3',amount:550,street:'翻牌前',stack_after:19450,pot_after:700,
      before:{pot:150,stack:20000,call:100,aggression:0,facing_all_in:false}},
    {action:'弃牌',seat_id:'bot-4',actor:'Bot 4',street:'翻牌前',stack_after:20000,pot_after:700,
      before:{pot:700,stack:20000,call:550,aggression:1,facing_all_in:false}},
  ],
}

describe('新手牌的座位交接',()=>{
  it('只展示当前座位和已经发生的动作，手牌与盲注不跳变',()=>{
    const playback=openingPlayback(deal,'standard')!
    expect(playback.steps.map(s=>s.kind)).toEqual(['think','action','think','action'])
    const views=playback.steps.map((_,cursor)=>playbackView({...playback,cursor},deal))
    expect(views.map(v=>turnLabel(v.table,v.focus))).toEqual(['轮到 UTG Bot 3','刚才 · UTG 加注至 5.5 bb','轮到 HJ Bot 4','刚才 · HJ 弃牌'])
    expect(views.map(v=>v.table.actions.length)).toEqual([0,1,1,2])
    expect(views.map(v=>v.table.pot)).toEqual([150,700,700,700])
    expect(views[0].table.seats.map(s=>s.bet)).toEqual([0,50,100,0,0])
    expect(views[2].table.seats[4].isFolded).toBe(false)
    expect(views[3].table.seats[4].isFolded).toBe(true)
    for(const {table} of views){
      expect(table.hero_cards).toEqual(deal.hero_cards)
      expect(table.legal_actions).toEqual([])
      expect(table.seats.reduce((v,s)=>v+s.stack,table.pot)).toBe(100000)
    }
    expect(turnLabel(deal)).toBe('轮到你行动')
    expect(positionLabel('CO')).toBe('CO · 按钮前一位')
  })
  it('快速模式、数据不一致、旧手牌和结算不重播',()=>{
    expect(openingPlayback(deal,'fast')).toBeNull()
    for(const delta of [{terminal:true},{community_cards:['K♦']},{actions:[]},{actions:[{...deal.actions[0],before:undefined}]},
      {seats:deal.seats.map(s=>({...s,bet:0}))}]){
      expect(openingPlayback({...deal,...delta},'standard')).toBeNull()
    }
  })
  it('不把自己刚做的加注误标为轮到自己',()=>{
    const after={...deal,actions:[...deal.actions,{...deal.actions[0],seat_id:'hero',actor:'你'}]}
    expect(withSeatCues(startPlayback(deal,after),after)?.steps.map(s=>s.kind)).toEqual(['action'])
  })
  it.each([5,6,7,8])('%i 名对手均有独立座位并保持左右顺序',count=>{
    const seats=Array.from({length:count},(_,i)=>arcSeat(i,count))
    expect(new Set(seats.map(s=>JSON.stringify(s))).size).toBe(count)
    expect(seats[0].x).toBeLessThan(20)
    expect(seats.at(-1)!.x).toBeGreaterThan(80)
  })
})
