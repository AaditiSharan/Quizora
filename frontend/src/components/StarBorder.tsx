import type { CSSProperties, ReactNode } from 'react'

type StarBorderProps = {
  children: ReactNode
  className?: string
  color?: string
  accent?: string
}

export default function StarBorder({
  children,
  className = '',
  color = 'var(--color-orange)',
  accent = 'var(--color-cyan)',
}: StarBorderProps) {
  return (
    <div
      className={`star-border ${className}`.trim()}
      style={{ '--star-color': color, '--star-accent': accent } as CSSProperties}
    >
      <div className="star-border-inner">{children}</div>
    </div>
  )
}
