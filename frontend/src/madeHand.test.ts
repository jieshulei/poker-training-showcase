import { describe, expect, it } from 'vitest'
import { madeHand } from './madeHand'

describe('visible cards', () => {
  it.each([
    ['A♠ A♦','口袋对 A'], ['10♠ J♠','J10 同花色'], ['K♠ Q♥','KQ 不同花色'],
    ['A♠ 2♦ 3♥ 4♦ 5♣','顺子'], ['A♠ 2♠ 3♠ 4♠ 5♠','同花顺'],
    ['A♠ A♦ 3♥ 3♦ 3♣ A♥','葫芦'], ['A♠ A♦ 3♥ A♣ A♥','四条'],
    ['2♠ 3♦ 4♠ 5♠ 6♠ 8♠','同花'], ['2♠ 3♦ 4♠ 4♥ 4♣','三条'],
    ['2♠ 3♦ 4♠ 4♥ 3♣ 2♥','两对'], ['2♠ 3♦ 4♠ 4♥ 7♣','一对 4'],
    ['2♠ 3♦ 4♠ 8♥ 7♣','8 高牌'], ['? ?',''],
    ['2♠ 3♦ 10♥ J♥ Q♥ K♥ A♥','同花顺'],
  ])('%s', (text, result) => {
    const cards = text.split(' ')
    expect(madeHand(cards.slice(0,2),cards.slice(2))).toBe(result)
  })
})
