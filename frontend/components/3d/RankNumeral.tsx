/** Outlined Top 10 rank: #1 cinema red, #2 champagne gold, the rest warm ivory. */
export function rankColor(rank: number): string {
  if (rank === 1) return 'var(--accent)'
  if (rank === 2) return 'var(--gold)'
  return 'var(--text)'
}

export function RankNumeral({ rank, className = '' }: { rank: number; className?: string }) {
  return (
    <svg
      viewBox="0 0 120 160"
      aria-hidden="true"
      data-rank={rank}
      className={`pointer-events-none select-none ${className}`}
    >
      <text
        x="60"
        y="140"
        textAnchor="middle"
        fontSize={rank >= 10 ? 120 : 160}
        fontWeight={800}
        fontFamily="var(--font-bricolage), sans-serif"
        fill="rgb(9 9 9 / 0.55)"
        stroke={rankColor(rank)}
        strokeWidth={4}
        paintOrder="stroke"
        letterSpacing={rank >= 10 ? -8 : 0}
      >
        {rank}
      </text>
    </svg>
  )
}
