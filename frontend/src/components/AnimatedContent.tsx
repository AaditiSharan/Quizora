import { useEffect, useRef, type ReactNode } from 'react'
import gsap from 'gsap'

type AnimatedContentProps = {
  children: ReactNode
  className?: string
  delay?: number
}

export default function AnimatedContent({ children, className = '', delay = 0 }: AnimatedContentProps) {
  const contentRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const element = contentRef.current
    if (!element || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return

    const tween = gsap.fromTo(
      element,
      { autoAlpha: 0, y: 12, filter: 'blur(3px)' },
      {
        autoAlpha: 1,
        y: 0,
        filter: 'blur(0px)',
        duration: 0.48,
        delay,
        ease: 'power2.out',
        clearProps: 'filter,transform',
      },
    )
    return () => {
      tween.kill()
    }
  }, [delay])

  return <div ref={contentRef} className={`animated-content ${className}`.trim()}>{children}</div>
}
