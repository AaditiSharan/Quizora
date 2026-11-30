import type { CSSProperties, ReactElement, ReactNode } from 'react'

type GradientTextProps = {
  children: ReactNode
  colors?: string[]
  animationSpeed?: number
  variant?: 'linear' | 'flow' | 'conic'
  angle?: number
  direction?: 'horizontal' | 'vertical' | 'diagonal'
  scale?: number
  yoyo?: boolean
  glow?: number
  showBorder?: boolean
  borderWidth?: number
  pauseOnHover?: boolean
  followPointer?: boolean
  className?: string
  style?: CSSProperties
}

declare function GradientText(props: GradientTextProps): ReactElement

export default GradientText
