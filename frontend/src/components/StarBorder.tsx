import type { CSSProperties, ElementType, ReactNode } from 'react'
import './StarBorder.css'

type StarBorderProps = {
  as?: ElementType
  className?: string
  children: ReactNode
  color?: string
  trailColor?: string
  duration?: number
  direction?: 'clockwise' | 'counterclockwise'
  stars?: number
  trailLength?: number
  thickness?: number
  radius?: number
  glow?: number
  hover?: 'brighten' | 'none'
  sparkle?: boolean
  theme?: 'light' | 'dark'
  backgroundColor?: string
  textColor?: string
  borderColor?: string
}

export default function StarBorder({
  as: Component = 'div',
  className = '',
  children,
  color = '#FFFFFF',
  trailColor = '#FFFFFF',
  duration = 5,
  direction = 'clockwise',
  stars = 1,
  trailLength = 0.25,
  thickness = 1.2,
  radius = 18,
  glow = 0.35,
  hover = 'brighten',
  sparkle = false,
  theme = 'light',
  backgroundColor = '#FFFFFF',
  textColor = '#18202F',
  borderColor = '#DCE1E6',
}: StarBorderProps) {
  const style: CSSProperties & {
    '--star-color': string
    '--star-trail-color': string
    '--star-duration': string
    '--star-direction': string
    '--star-trail-length': number
    '--star-thickness': string
    '--star-radius': string
    '--star-glow': number
    '--star-background': string
    '--star-text-color': string
    '--star-border-color': string
  } = {
    '--star-color': color,
    '--star-trail-color': trailColor,
    '--star-duration': `${duration}s`,
    '--star-direction': direction === 'clockwise' ? 'normal' : 'reverse',
    '--star-trail-length': trailLength,
    '--star-thickness': `${thickness}px`,
    '--star-radius': `${radius}px`,
    '--star-glow': glow,
    '--star-background': backgroundColor,
    '--star-text-color': textColor,
    '--star-border-color': borderColor,
  }

  return (
    <Component
      className={`star-border star-border--${theme} star-border--hover-${hover} ${className}`.trim()}
      style={style}
      data-stars={stars}
      data-sparkle={sparkle}
    >
      <span className="star-border__trail" aria-hidden="true" />
      <div className="star-border__content">{children}</div>
    </Component>
  )
}
