type CardSize = 'xs' | 'sm' | 'md' | 'lg'

export function PlayingCard({ value, hidden = false, slot = false, size = 'sm' }: {
  value?: string
  hidden?: boolean
  slot?: boolean
  size?: CardSize
}) {
  if (slot) {
    return <span className={`card card--slot card--${size}`} aria-label="未发牌" />
  }
  if (hidden) {
    return (
      <span className={`card card--back card--${size}`} aria-label="暗牌">
        <span className="card__back-mark" aria-hidden="true">♠</span>
      </span>
    )
  }
  if (!value) {
    return <span className={`card card--slot card--${size}`} aria-label="未发牌" />
  }
  const suit = value.slice(-1)
  const rawRank = value.slice(0, -1)
  const rank = rawRank === 'T' ? '10' : rawRank
  const red = suit === '♥' || suit === '♦'
  return (
    <span className={`card card--${size} ${red ? 'card--red' : 'card--black'}`} aria-label={`${rank}${suit}`}>
      <span className="card__rank" aria-hidden="true">{rank}</span>
      <span className="card__suit" aria-hidden="true">{suit}</span>
    </span>
  )
}
