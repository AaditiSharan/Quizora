import type { CSSProperties, ReactNode } from 'react'
import './GradientText.css'

type GradientTextProps = {
  children: ReactNode
  colors?: string[]
  animationSpeed?: number
  variant?: 'flow'
  glow?: number
}

export default function GradientText({
  children,
  colors = ['#FB6C00', '#F14A00', '#68748A', '#18202F'],
  animationSpeed = 8,
  variant = 'flow',
  glow = 0.15,
}: GradientTextProps) {
  const style: CSSProperties & {
    '--gradient-duration': string
    '--gradient-glow': number
  } = {
    backgroundImage: `linear-gradient(100deg, ${colors.join(', ')})`,
    '--gradient-duration': `${animationSpeed}s`,
    '--gradient-glow': glow,
  }

  return <span className={`gradient-text gradient-text--${variant}`} style={style}>{children}</span>
}
