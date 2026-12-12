/** Describe only the two visible hole cards and the current board. No equity inference. */
export function madeHand(hole: string[], board: string[]) {
  const cards = [...hole, ...board]
  if (hole.length !== 2 || ![0,3,4,5].includes(board.length) ||
    cards.some(card => !/^(10|[2-9TJQKA])[♥♦♣♠]$/.test(card))) return ''
  const ranks = cards.map(card => card.slice(0,-1).replace('10','T'))
  const display = (rank: string) => rank === 'T' ? '10' : rank
  const ordering = '23456789TJQKA'
  const unique = [...new Set(ranks)].sort((a,b) => ordering.indexOf(b)-ordering.indexOf(a))
  if (!board.length) {
    if (unique.length === 1) return '口袋对 ' + display(unique[0])
    return unique.map(display).join('') + (hole[0].at(-1) === hole[1].at(-1) ? ' 同花色' : ' 不同花色')
  }
  function straight(values: string[]) {
    const line = 'A' + ordering
    return [...line.slice(0,-4)].some((_,i) => [...line.slice(i,i+5)].every(r => values.includes(r)))
  }
  const flush = [...'♥♦♣♠'].map(s => ranks.filter((_,i) => cards[i].endsWith(s))).find(group => group.length >= 5)
  const counts = unique.map(r => ranks.filter(value => value === r).length)
  const pairs = counts.filter(count => count >= 2).length
  if (flush && straight(flush)) return '同花顺'
  if (counts.includes(4)) return '四条'
  if (counts.includes(3) && pairs >= 2) return '葫芦'
  if (flush) return '同花'
  if (straight(unique)) return '顺子'
  if (counts.includes(3)) return '三条'
  if (pairs >= 2) return '两对'
  if (pairs) return '一对 ' + display(unique[counts.indexOf(2)])
  return display(unique[0]) + ' 高牌'
}
