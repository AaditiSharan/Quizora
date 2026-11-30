import { useRef } from 'react'
import { useGSAP } from '@gsap/react'
import gsap from 'gsap'
import { SplitText as GsapSplitText } from 'gsap/SplitText'

gsap.registerPlugin(useGSAP, GsapSplitText)

type SplitTextProps = {
  tag?: 'h1' | 'span'
  text: string
  className?: string
  effect?: 'rise'
  splitType?: 'chars' | 'words' | 'lines'
  delay?: number
  duration?: number
  staggerFrom?: 'start' | 'center' | 'end' | 'random'
  trigger?: 'load'
  hoverEffect?: 'none'
  loop?: boolean
  mask?: boolean
  textAlign?: 'left' | 'center' | 'right'
}

export default function SplitText({
  tag = 'h1',
  text,
  className,
  effect = 'rise',
  splitType = 'chars',
  delay = 35,
  duration = 0.9,
  staggerFrom = 'start',
  trigger = 'load',
  hoverEffect = 'none',
  loop = false,
  mask = false,
  textAlign = 'center',
}: SplitTextProps) {
  const headingRef = useRef<HTMLElement | null>(null)

  useGSAP(() => {
    const heading = headingRef.current
    if (
      !heading ||
      trigger !== 'load' ||
      hoverEffect !== 'none' ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) return

    const split = GsapSplitText.create(heading, {
      type: splitType,
      charsClass: 'split-text-char',
      aria: 'auto',
      autoSplit: true,
      ...(mask ? { mask: splitType } : {}),
      onSplit(instance) {
        const targets = splitType === 'chars'
          ? instance.chars
          : splitType === 'words'
            ? instance.words
            : instance.lines

        return gsap.from(targets, {
          yPercent: effect === 'rise' ? 100 : 0,
          autoAlpha: 0,
          duration,
          stagger: { each: delay / 1000, from: staggerFrom },
          ease: 'power3.out',
          repeat: loop ? -1 : 0,
          clearProps: loop ? undefined : 'transform,opacity,visibility',
        })
      },
    })

    return () => split.revert()
  }, {
    scope: headingRef,
    dependencies: [delay, duration, effect, hoverEffect, loop, mask, splitType, staggerFrom, text, trigger],
    revertOnUpdate: true,
  })

  const Tag = tag
  return <Tag ref={element => { headingRef.current = element }} className={className} style={{ textAlign }}>{text}</Tag>
}
