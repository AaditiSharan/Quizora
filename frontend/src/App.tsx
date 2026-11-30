
import { useEffect, useState } from 'react'
import { ArrowLeft, ArrowRight, BookOpen, Check, FileText, LoaderCircle, Sparkles, UploadCloud } from 'lucide-react'

const API = import.meta.env.VITE_API_URL ?? 'http://localhost:8000'
const HEADERS = { 'X-User-ID': 'local-user' }

type Question = {
  question: string
  options: string[]
  answer: string
  explanation: string
  evidence?: { text?: string; page_number?: number }
}

type Note = {
  id: string
  name: string | null
  preview: string
  created_at: string
}

type Job = {
  id: string
  status: string
  error?: string | null
  result?: { document_id?: string; questions?: Question[] } | null
}

type View = 'home' | 'library' | 'quiz'

async function readJson(response: Response) {
  const data = await response.json().catch(() => ({}))
  if (!response.ok) {
    const detail = typeof data.detail === 'string' ? data.detail : 'Something went wrong. Please try again.'
    throw new Error(detail)
  }
  return data
}

async function waitForJob(id: string): Promise<Job> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const response = await fetch(`${API}/jobs/${id}`, { headers: HEADERS })
    const job = await readJson(response) as Job
    if (job.status === 'succeeded' || job.status === 'failed') return job
    await new Promise(resolve => window.setTimeout(resolve, 700))
  }
  throw new Error('The quiz is taking too long. Check that the Quizora API is running, then try again.')
}

export default function App() {
  const [view, setView] = useState<View>('home')
  const [notes, setNotes] = useState<Note[]>([])
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [quizTitle, setQuizTitle] = useState('Practice quiz')
  const [questions, setQuestions] = useState<Question[]>([])
  const [loadingQuiz, setLoadingQuiz] = useState(false)

  async function loadNotes() {
    try {
      const response = await fetch(`${API}/documents`, { headers: HEADERS })
      if (response.ok) setNotes((await response.json()).items)
    } catch { /* Library stays empty until the API is reachable. */ }
  }

  useEffect(() => { void loadNotes() }, [])

  async function beginQuiz(documentId: string, title: string) {
    setView('quiz')
    setQuizTitle(title)
    setQuestions([])
    setError('')
    setLoadingQuiz(true)
    try {
      const started = await readJson(await fetch(`${API}/jobs/generation`, {
        method: 'POST',
        headers: { ...HEADERS, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: `Quiz me on ${title}`,
          item_count: 8,
          document_id: documentId,
        }),
      }))
      const job = await waitForJob(started.id)
      if (job.status === 'failed') throw new Error(job.error || 'Could not build a quiz from these notes.')
      const built = job.result?.questions ?? []
      if (!built.length) throw new Error('These notes did not produce any quiz questions. Try notes written in complete sentences.')
      setQuestions(built)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not build the quiz.')
    } finally {
      setLoadingQuiz(false)
    }
  }

  async function ingest(body: FormData | { text: string; document_name: string }) {
    const response = body instanceof FormData
      ? await fetch(`${API}/jobs/ingestion/upload`, { method: 'POST', headers: HEADERS, body })
      : await fetch(`${API}/jobs/ingestion`, {
        method: 'POST',
        headers: { ...HEADERS, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
    const started = await readJson(response)
    const job = await waitForJob(started.id)
    if (job.status === 'failed' || !job.result?.document_id) {
      throw new Error(job.error || 'Could not save these notes.')
    }
    await loadNotes()
    return job.result.document_id
  }

  async function uploadPdf(file?: File) {
    if (!file) return
    setBusy(true)
    setError('')
    setView('quiz')
    setQuizTitle(file.name.replace(/\.pdf$/i, ''))
    setQuestions([])
    setLoadingQuiz(true)
    try {
      const form = new FormData()
      form.append('file', file)
      const documentId = await ingest(form)
      await beginQuiz(documentId, file.name.replace(/\.pdf$/i, ''))
    } catch (reason) {
      setLoadingQuiz(false)
      setError(reason instanceof Error ? reason.message : 'Could not read that PDF.')
    } finally {
      setBusy(false)
    }
  }

  async function saveNotes(startQuiz: boolean) {
    const notesText = text.trim()
    if (!notesText) return
    setBusy(true)
    setError('')
    try {
      const title = 'Pasted notes'
      const documentId = await ingest({ text: notesText, document_name: title })
      setText('')
      if (startQuiz) await beginQuiz(documentId, title)
      else setView('library')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not save these notes.')
    } finally {
      setBusy(false)
    }
  }

  if (view === 'quiz') {
    return (
      <QuizPage
        title={quizTitle}
        questions={questions}
        loading={loadingQuiz}
        error={error}
        onBack={() => { setError(''); setView('home') }}
      />
    )
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <a className="brand" href="#"><span className="brand-mark"><Sparkles size={17} /></span>quizora<span className="brand-dot">.</span></a>
        <div className="workspace-label">WORKSPACE</div>
        <button className={`nav-item ${view === 'home' ? 'selected' : ''}`} onClick={() => setView('home')}><Sparkles size={17} /> Study studio</button>
        <button className={`nav-item ${view === 'library' ? 'selected' : ''}`} onClick={() => { setView('library'); void loadNotes() }}><BookOpen size={17} /> My library</button>
      </aside>
      <main className="main">
        <header className="topbar">
          <div className="crumb">Workspace <span>/</span> {view === 'home' ? 'Study studio' : 'My library'}</div>
          <div className="profile"><span className="avatar">S</span><span>Student</span></div>
        </header>
        <div className="content">
          {view === 'home' ? (
            <>
              <section className="welcome">
                <div>
                  <div className="eyebrow"><span className="sparkle-small">✳</span> YOUR PERSONAL STUDY SPACE</div>
                  <h1>Upload notes.<br /><em>Practice them.</em></h1>
                  <p>Add a PDF or paste your notes. Quizora opens a quiz with one question at a time, then shows the answer from your notes.</p>
                </div>
              </section>
              <section className="create-grid">
                <div className="panel source-panel">
                  <div className="panel-heading"><div><span className="step">01</span><h2>Upload a PDF</h2></div></div>
                  <p className="muted">The quiz opens as soon as your file is ready.</p>
                  <label className="dropzone dropzone-large">
                    <UploadCloud size={28} />
                    <strong>{busy ? 'Reading your PDF…' : <>Drop a PDF or <u>browse</u></>}</strong>
                    <span>PDF only · up to 25 MB</span>
                    <input
                      type="file"
                      accept="application/pdf,.pdf"
                      disabled={busy}
                      onChange={event => {
                        const file = event.target.files?.[0]
                        event.target.value = ''
                        void uploadPdf(file)
                      }}
                    />
                  </label>
                </div>
                <div className="panel source-panel">
                  <div className="panel-heading"><div><span className="step">02</span><h2>Or paste notes</h2></div></div>
                  <p className="muted">Save them in your library, or start a quiz right away.</p>
                  <textarea value={text} onChange={event => setText(event.target.value)} placeholder="Paste your study notes here…" rows={8} />
                  <div className="button-row">
                    <button className="button secondary" disabled={!text.trim() || busy} onClick={() => void saveNotes(false)}>Save to library</button>
                    <button className="button primary inline" disabled={!text.trim() || busy} onClick={() => void saveNotes(true)}>
                      {busy ? <LoaderCircle className="spin" size={16} /> : <Sparkles size={16} />} Start quiz
                    </button>
                  </div>
                </div>
              </section>
              {error && view === 'home' && <div className="error">{error}</div>}
            </>
          ) : (
            <section>
              <section className="welcome compact">
                <div>
                  <div className="eyebrow"><span className="sparkle-small">✳</span> SAVED NOTES</div>
                  <h1>Your <em>library.</em></h1>
                  <p>Every PDF and pasted note is kept here. Open a card to practice that note.</p>
                </div>
              </section>
              {notes.length === 0 ? (
                <div className="empty library-empty">
                  <div className="empty-icon"><FileText size={19} /></div>
                  <div>
                    <strong>No notes yet</strong>
                    <small>Upload a PDF or paste notes in Study studio. They will show up here as cards.</small>
                  </div>
                </div>
              ) : (
                <div className="note-grid">
                  {notes.map(note => (
                    <article key={note.id} className="note-card">
                      <div className="note-icon"><FileText size={18} /></div>
                      <h2>{note.name || 'Untitled notes'}</h2>
                      <p>{note.preview || 'No preview available.'}</p>
                      <small>{new Date(note.created_at).toLocaleString()}</small>
                      <button className="button primary inline" onClick={() => void beginQuiz(note.id, note.name || 'Untitled notes')}>
                        <Sparkles size={15} /> Start quiz
                      </button>
                    </article>
                  ))}
                </div>
              )}
            </section>
          )}
          <footer>Quizora · your notes stay on this computer</footer>
        </div>
      </main>
    </div>
  )
}

function QuizPage({ title, questions, loading, error, onBack }: {
  title: string
  questions: Question[]
  loading: boolean
  error: string
  onBack: () => void
}) {
  const [index, setIndex] = useState(0)
  const [picks, setPicks] = useState<Record<number, string>>({})
  const question = questions[index]
  const picked = question ? picks[index] : undefined
  const answered = Boolean(picked)

  useEffect(() => { setIndex(0); setPicks({}) }, [questions])

  return (
    <div className="quiz-page">
      <header className="quiz-top">
        <button className="back-link" onClick={onBack}><ArrowLeft size={16} /> Back</button>
        <strong>{title}</strong>
        <span>{questions.length ? `${index + 1} / ${questions.length}` : 'Quiz'}</span>
      </header>
      <main className="quiz-stage">
        {loading && (
          <div className="flashcard loading-card">
            <LoaderCircle className="spin" size={28} />
            <h2>Building your quiz</h2>
            <p>Reading the notes and writing questions. This usually takes a few seconds.</p>
          </div>
        )}
        {!loading && error && (
          <div className="flashcard">
            <h2>Could not make a quiz</h2>
            <p className="quiz-error">{error}</p>
            <button className="button primary inline" onClick={onBack}>Back to notes</button>
          </div>
        )}
        {!loading && !error && question && (
          <article className="flashcard">
            <p className="question-kicker">Question {index + 1}</p>
            <h2>{question.question}</h2>
            <div className="choices">
              {question.options.map(option => {
                const isPick = picked === option
                const isCorrect = option === question.answer
                const tone = answered && isCorrect ? 'correct' : answered && isPick ? 'wrong' : ''
                return (
                  <button
                    key={option}
                    className={`choice ${tone}`}
                    disabled={answered}
                    onClick={() => setPicks(current => ({ ...current, [index]: option }))}
                  >
                    <span>{option}</span>
                    {answered && isCorrect && <Check size={18} />}
                  </button>
                )
              })}
            </div>
            {answered && (
              <div className="answer-panel">
                <p><strong>Correct answer.</strong> {question.answer}</p>
                <p>{question.explanation}</p>
                {question.evidence?.text && (
                  <blockquote>
                    From your notes{question.evidence.page_number ? `, page ${question.evidence.page_number}` : ''}: {question.evidence.text}
                  </blockquote>
                )}
              </div>
            )}
            <div className="quiz-nav">
              <button className="button secondary inline" disabled={index === 0} onClick={() => setIndex(index - 1)}>
                <ArrowLeft size={15} /> Previous
              </button>
              <button className="button primary inline" disabled={index >= questions.length - 1} onClick={() => setIndex(index + 1)}>
                Next <ArrowRight size={15} />
              </button>
            </div>
          </article>
        )}
      </main>
    </div>
  )
}
