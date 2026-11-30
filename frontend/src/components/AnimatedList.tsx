import { useRef, type KeyboardEvent } from 'react'
import { Check, FileText } from 'lucide-react'

type DocumentItem = {
  id: string
  name: string
  created_at: string
  preview: string
}

type AnimatedListProps = {
  documents: DocumentItem[]
  selectedDocumentId: string
  onSelect: (id: string) => void
  disabled?: boolean
}

export default function AnimatedList({
  documents,
  selectedDocumentId,
  onSelect,
  disabled = false,
}: AnimatedListProps) {
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([])

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>, currentIndex: number) {
    let nextIndex = currentIndex
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % documents.length
    else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + documents.length) % documents.length
    else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = documents.length - 1
    else return

    event.preventDefault()
    onSelect(documents[nextIndex].id)
    itemRefs.current[nextIndex]?.focus()
  }

  if (!documents.length) return <p className="animated-list-empty">No PDFs uploaded yet.</p>

  return (
    <div className="animated-list" role="radiogroup" aria-label="Choose a PDF for this quiz" aria-orientation="vertical">
      {documents.map((document, index) => {
        const selected = document.id === selectedDocumentId
        return (
          <button
            key={document.id}
            ref={element => { itemRefs.current[index] = element }}
            className={`animated-list-item ${selected ? 'selected' : ''}`}
            style={{ animationDelay: `${Math.min(index, 8) * 35}ms` }}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected || (!selectedDocumentId && index === 0) ? 0 : -1}
            disabled={disabled}
            onClick={() => onSelect(document.id)}
            onKeyDown={event => handleKeyDown(event, index)}
          >
            <FileText size={16} aria-hidden="true" />
            <span className="animated-list-copy">
              <strong title={document.name}>{document.name}</strong>
              <small>Added {new Date(document.created_at).toLocaleDateString()}</small>
              {document.preview && <small className="animated-list-preview">{document.preview}</small>}
            </span>
            {selected && <Check className="animated-list-check" size={16} aria-hidden="true" />}
          </button>
        )
      })}
    </div>
  )
}
