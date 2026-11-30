import { useEffect, useRef, useState } from 'react'
import gsap from 'gsap'
import { LoaderCircle, Plus } from 'lucide-react'
import AnimatedList from './components/AnimatedList'
import './StaggeredMenu.css'

export default function StaggeredMenu({
  position = 'left',
  items,
  activeValue,
  onNavigate,
  documents = [],
  documentsLoading = false,
  documentsError = '',
  selectedDocumentId = '',
  uploadStatus = '',
  uploadError = '',
  onSelectDocument,
  onUploadPdf,
}) {
  const [open, setOpen] = useState(false)
  const toggleRef = useRef(null)
  const panelRef = useRef(null)
  const scrimRef = useRef(null)
  const layerRefs = useRef([])
  const itemRefs = useRef([])
  const lineRefs = useRef([])

  useEffect(() => {
    gsap.set(panelRef.current, { xPercent: position === 'left' ? -105 : 105, autoAlpha: 0 })
    gsap.set(layerRefs.current, { xPercent: position === 'left' ? -105 : 105, autoAlpha: 0 })
    gsap.set(scrimRef.current, { autoAlpha: 0 })
    gsap.set(lineRefs.current, { clearProps: 'all' })
  }, [position])

  useEffect(() => {
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const duration = reducedMotion ? 0.01 : 0.62
    const timeline = gsap.timeline()
    if (open) {
      document.body.style.overflow = 'hidden'
      timeline
        .set([panelRef.current, ...layerRefs.current], { visibility: 'visible' })
        .to(scrimRef.current, { autoAlpha: 1, duration: duration * 0.7 }, 0)
        .to(layerRefs.current, { xPercent: 0, autoAlpha: 1, duration, stagger: 0.08, ease: 'power3.out' }, 0)
        .to(panelRef.current, { xPercent: 0, autoAlpha: 1, duration, ease: 'power3.out' }, 0.08)
        .fromTo(itemRefs.current, { y: 16, autoAlpha: 0 }, {
          y: 0, autoAlpha: 1, duration: duration * 0.55, stagger: 0.055, ease: 'power2.out',
        }, 0.34)
      timeline.eventCallback('onComplete', () => itemRefs.current[0]?.focus())
      gsap.to(lineRefs.current[0], { rotate: 45, y: 5, duration: duration * 0.45, ease: 'power2.out' })
      gsap.to(lineRefs.current[1], { rotate: -45, y: -3, duration: duration * 0.45, ease: 'power2.out' })
    } else {
      document.body.style.overflow = ''
      timeline
        .to(itemRefs.current, { y: 8, autoAlpha: 0, duration: duration * 0.3, stagger: 0.02, ease: 'power1.in' }, 0)
        .to(panelRef.current, { xPercent: position === 'left' ? -105 : 105, autoAlpha: 0, duration, ease: 'power2.in' }, 0.06)
        .to(layerRefs.current, { xPercent: position === 'left' ? -105 : 105, autoAlpha: 0, duration: duration * 0.85, stagger: 0.04, ease: 'power2.in' }, 0.02)
        .to(scrimRef.current, { autoAlpha: 0, duration: duration * 0.7 }, 0)
      gsap.to(lineRefs.current, { rotate: 0, y: 0, duration: duration * 0.4, ease: 'power2.out' })
      timeline.eventCallback('onComplete', () => toggleRef.current?.focus())
    }
    return () => {
      timeline.kill()
      document.body.style.overflow = ''
    }
  }, [open, position])

  useEffect(() => {
    const closeOnEscape = event => {
      if (event.key === 'Escape' && open) setOpen(false)
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [open])

  function handlePanelKeyDown(event) {
    if (event.key !== 'Tab' || !panelRef.current) return
    const focusable = panelRef.current.querySelectorAll(
      'button:not(:disabled):not([tabindex="-1"]), select:not(:disabled)',
    )
    if (!focusable.length) return
    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      last?.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first?.focus()
    }
  }

  function chooseItem(item) {
    setOpen(false)
    onNavigate(item.value)
  }

  function chooseDocument(documentId) {
    onSelectDocument(documentId)
    setOpen(false)
  }

  function startUpload() {
    onUploadPdf()
    setOpen(false)
  }

  return (
    <div className={`staggered-menu-root menu-${position} ${open ? 'menu-open' : ''}`}>
      <button
        ref={toggleRef}
        className={`staggered-menu-toggle ${open ? 'is-open' : ''}`}
        type="button"
        aria-label={open ? 'Close navigation menu' : 'Open navigation menu'}
        aria-expanded={open}
        aria-controls="quizora-navigation"
        onClick={() => setOpen(current => !current)}
      >
        <span ref={element => { lineRefs.current[0] = element }} />
        <span ref={element => { lineRefs.current[1] = element }} />
      </button>

      <button
        ref={scrimRef}
        className="staggered-menu-scrim"
        type="button"
        tabIndex={open ? 0 : -1}
        aria-label="Close navigation menu"
        aria-hidden={!open}
        onClick={() => setOpen(false)}
      />

      <div className="staggered-menu-layers" aria-hidden="true">
        {[0, 1, 2].map((layer, index) => (
          <div
            key={layer}
            ref={element => { layerRefs.current[index] = element }}
            className={`staggered-menu-layer menu-layer-${index + 1}`}
          />
        ))}
      </div>

      <aside
        ref={panelRef}
        id="quizora-navigation"
        className="staggered-menu-panel"
        role="dialog"
        aria-modal={open ? 'true' : undefined}
        aria-label="Quizora navigation"
        aria-hidden={!open}
        onKeyDown={handlePanelKeyDown}
      >
        <div className="menu-panel-brand"><span className="menu-brand-mark">Q</span>Quizora</div>
        <p className="menu-kicker">WORKSPACE</p>
        <nav aria-label="Main navigation">
          {items.map((item, index) => {
            const Icon = item.icon
            return (
              <button
                key={item.value}
                ref={element => { itemRefs.current[index] = element }}
                className={`staggered-menu-item ${activeValue === item.value ? 'active' : ''}`}
                type="button"
                tabIndex={open ? 0 : -1}
                onClick={() => chooseItem(item)}
              >
                <Icon size={18} aria-hidden="true" />
                <span>{item.label}</span>
                {activeValue === item.value && <span className="menu-active-indicator" aria-label="Current page" />}
              </button>
            )
          })}
        </nav>
        <section className="menu-pdf-library" aria-labelledby="menu-pdf-heading">
          <div className="menu-pdf-header">
            <h2 id="menu-pdf-heading">My PDFs</h2>
            <button
              className="menu-upload-button"
              type="button"
              onClick={startUpload}
              disabled={Boolean(uploadStatus)}
              aria-label={uploadStatus ? 'PDF upload in progress' : 'Upload PDF'}
            >
              {uploadStatus ? <LoaderCircle className="spin" size={15} aria-hidden="true" /> : <Plus size={16} aria-hidden="true" />}
              <span>{uploadStatus ? 'Working…' : 'Upload PDF'}</span>
            </button>
          </div>
          {uploadStatus && <p className="menu-upload-status" role="status">{uploadStatus}</p>}
          {uploadError && <p className="menu-upload-error" role="alert">{uploadError}</p>}
          {documentsLoading && !documents.length ? (
            <p className="menu-pdf-message" role="status"><LoaderCircle className="spin" size={14} /> Loading PDFs…</p>
          ) : documentsError && !documents.length ? (
            <p className="menu-pdf-message" role="alert">{documentsError}</p>
          ) : (
            <AnimatedList
              documents={documents}
              selectedDocumentId={selectedDocumentId}
              onSelect={chooseDocument}
              disabled={Boolean(uploadStatus)}
            />
          )}
        </section>
        <p className="menu-footer">A quieter way to learn.</p>
      </aside>
    </div>
  )
}
