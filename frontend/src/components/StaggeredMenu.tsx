import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { gsap } from 'gsap'
import { X } from 'lucide-react'
import './StaggeredMenu.css'

export type StaggeredMenuPage = 'dashboard' | 'history' | 'library'
export type StaggeredMenuItem = { id: StaggeredMenuPage; label: string }

type StaggeredMenuProps = {
  items: StaggeredMenuItem[]
  activeItem: StaggeredMenuPage
  onItemSelect: (item: StaggeredMenuPage) => void
  onOpenChange?: (open: boolean) => void
  position?: 'left' | 'right'
  colors?: string[]
  accentColor?: string
  menuButtonColor?: string
  openMenuButtonColor?: string
  displaySocials?: boolean
  displayItemNumbering?: boolean
  changeMenuColorOnOpen?: boolean
  closeOnClickAway?: boolean
  isFixed?: boolean
}

export default function StaggeredMenu({
  items,
  activeItem,
  onItemSelect,
  onOpenChange,
  position = 'left',
  colors = ['#18202F', '#68748A', '#F14A00'],
  accentColor = '#FB6C00',
  menuButtonColor = '#18202F',
  openMenuButtonColor = '#18202F',
  displaySocials = false,
  displayItemNumbering = true,
  changeMenuColorOnOpen = true,
  closeOnClickAway = true,
  isFixed = true,
}: StaggeredMenuProps) {
  const [isOpen, setIsOpen] = useState(false)
  const toggleRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLElement>(null)
  const backdropRef = useRef<HTMLButtonElement>(null)
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([])
  const animationRef = useRef<gsap.core.Timeline | null>(null)

  const style: CSSProperties & {
    '--menu-color-dark': string
    '--menu-color-muted': string
    '--menu-color-accent': string
    '--menu-accent': string
    '--menu-toggle-color': string
  } = {
    '--menu-color-dark': colors[0] ?? '#18202F',
    '--menu-color-muted': colors[1] ?? '#68748A',
    '--menu-color-accent': colors[2] ?? '#F14A00',
    '--menu-accent': accentColor,
    '--menu-toggle-color': isOpen && changeMenuColorOnOpen ? openMenuButtonColor : menuButtonColor,
  }

  useLayoutEffect(() => {
    const panel = panelRef.current
    const backdrop = backdropRef.current
    if (!panel || !backdrop) return

    animationRef.current?.kill()
    animationRef.current = null
    const menuItems = itemRefs.current.filter((item): item is HTMLButtonElement => item !== null)
    gsap.killTweensOf([panel, backdrop, ...menuItems])

    if (isOpen) {
      panel.style.visibility = 'visible'
      backdrop.style.visibility = 'visible'

      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        gsap.set(panel, { x: 0 })
        gsap.set(backdrop, { autoAlpha: 1 })
        gsap.set(menuItems, { y: 0, autoAlpha: 1 })
      } else {
        const timeline = gsap.timeline()
        animationRef.current = timeline
        timeline
          .fromTo(panel, { x: position === 'left' ? '-100%' : '100%' }, { x: 0, duration: 0.55, ease: 'power3.out' }, 0)
          .fromTo(backdrop, { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.28, ease: 'power1.out' }, 0)
          .fromTo(menuItems, { y: 22, autoAlpha: 0 }, { y: 0, autoAlpha: 1, duration: 0.32, stagger: 0.07, ease: 'power2.out' }, 0.14)
      }
    } else if (panel.style.visibility === 'visible') {
      const finishClose = () => {
        panel.style.visibility = 'hidden'
        backdrop.style.visibility = 'hidden'
        onOpenChange?.(false)
      }

      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        gsap.set([panel, backdrop, ...menuItems], { clearProps: 'all' })
        finishClose()
      } else {
        const timeline = gsap.timeline({ onComplete: finishClose })
        animationRef.current = timeline
        timeline
          .to(menuItems, { y: -8, autoAlpha: 0, duration: 0.16, stagger: 0.025, ease: 'power1.in' }, 0)
          .to(panel, { x: position === 'left' ? '-100%' : '100%', duration: 0.38, ease: 'power2.in' }, 0)
          .to(backdrop, { autoAlpha: 0, duration: 0.28, ease: 'power1.out' }, 0)
      }
    }

    return () => {
      animationRef.current?.kill()
      animationRef.current = null
      gsap.killTweensOf([panel, backdrop, ...menuItems])
    }
  }, [isOpen, onOpenChange, position])

  useEffect(() => {
    if (!isOpen) return
    itemRefs.current[0]?.focus()

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setIsOpen(false)
        toggleRef.current?.focus()
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [isOpen, onOpenChange])

  function closeMenu() {
    setIsOpen(false)
    toggleRef.current?.focus()
  }

  function toggleMenu() {
    const next = !isOpen
    if (next) onOpenChange?.(true)
    setIsOpen(next)
  }

  return (
    <div
      className={`staggered-menu staggered-menu--${position}${isFixed ? ' staggered-menu--fixed' : ''}`}
      style={style}
      data-display-socials={displaySocials}
    >
      <button
        ref={toggleRef}
        type="button"
        className="staggered-menu__toggle"
        aria-label={isOpen ? 'Close navigation menu' : 'Open navigation menu'}
        aria-expanded={isOpen}
        aria-controls="quizora-navigation-panel"
        onClick={toggleMenu}
      >
        {isOpen
          ? <X size={19} aria-hidden="true"/>
          : <><img className="staggered-menu__toggle-logo" src="/quizora-icon.png" alt="" draggable={false}/><span>Quizora</span></>}
      </button>
      <button
        ref={backdropRef}
        type="button"
        className="staggered-menu__backdrop"
        aria-label="Close navigation menu"
        aria-hidden={!isOpen}
        tabIndex={isOpen && closeOnClickAway ? 0 : -1}
        onClick={closeOnClickAway ? closeMenu : undefined}
      />
      <aside
        ref={panelRef}
        id="quizora-navigation-panel"
        className="staggered-menu__panel"
        aria-hidden={!isOpen}
        role="dialog"
        aria-modal="true"
        aria-label="Main navigation"
      >
        <div className="staggered-menu__panel-header">
          <a className="staggered-menu__brand" href="#" onClick={event => event.preventDefault()} aria-label="Quizora home">
            <img className="staggered-menu__brand-logo" src="/quizora-icon.png" alt="" draggable={false}/>
            <span>Quizora</span>
          </a>
        </div>
        <nav aria-label="Main">
          <ul className="staggered-menu__items">
            {items.map((item, index) => (
              <li key={item.id}>
                <button
                  ref={element => { itemRefs.current[index] = element }}
                  type="button"
                  className={`staggered-menu__item${item.id === activeItem ? ' is-active' : ''}`}
                  aria-current={item.id === activeItem ? 'page' : undefined}
                  onClick={() => {
                    onItemSelect(item.id)
                    closeMenu()
                  }}
                >
                  {displayItemNumbering && <span className="staggered-menu__number">{String(index + 1).padStart(2, '0')}</span>}
                  <span>{item.label}</span>
                </button>
              </li>
            ))}
          </ul>
        </nav>
      </aside>
    </div>
  )
}
