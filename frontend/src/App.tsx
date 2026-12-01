import { useEffect, useState } from 'react'
import { ArrowLeft, ArrowRight, ArrowUpRight, BookOpen, Check, ChevronDown, Clock3, FileText, LoaderCircle, Plus, RefreshCw, Sparkles, X } from 'lucide-react'
import GradientText from './components/GradientText'
import StarBorder from './components/StarBorder'
import StaggeredMenu, { type StaggeredMenuItem, type StaggeredMenuPage } from './components/StaggeredMenu'
import './results.css'

const API = import.meta.env.VITE_API_URL ?? 'http://localhost:8000'
const navigationItems: StaggeredMenuItem[] = [
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'history', label: 'History' },
  { id: 'library', label: 'My Library' },
]
type Job = { id: string; kind: string; status: string; progress: number; result?: Record<string, unknown> | null; error?: string | null; created_at: string }
type Document = { id: string; name: string | null; preview: string; created_at: string }
type Question = { question: string; options: string[]; answer: string; explanation?: string; difficulty?: string; evidence?: { page_number?: number; start_char?: number; end_char?: number; text?: string } }

export default function App() {
  const [page, setPage] = useState<StaggeredMenuPage>('dashboard')
  const [menuOpen, setMenuOpen] = useState(false)
  const [error, setError] = useState('')
  const [historyError, setHistoryError] = useState('')
  const [documentsError, setDocumentsError] = useState('')
  const [historyLoading, setHistoryLoading] = useState(true)
  const [prompt, setPrompt] = useState('')
  const [libraryOpen, setLibraryOpen] = useState(false)
  const [jobs, setJobs] = useState<Job[]>([])
  const [documents, setDocuments] = useState<Document[]>([])
  const [selectedDocumentId, setSelectedDocumentId] = useState('')
  const [pendingUploadJobId, setPendingUploadJobId] = useState('')
  const [busy, setBusy] = useState(false)
  const [quizTitle, setQuizTitle] = useState('Practice quiz')
  const [questions, setQuestions] = useState<Question[]>([])
  const [loadingQuiz, setLoadingQuiz] = useState(false)
  const [quizView, setQuizView] = useState(false)
  const [publishedCount, setPublishedCount] = useState(0)
  const [requestedCount, setRequestedCount] = useState(0)

  async function loadNotes() {
    const headers = { 'X-User-ID': 'local-user' }
    try {
      const response = await fetch(`${API}/jobs?limit=20`, { headers })
      if (!response.ok) throw new Error('Could not load your history.')
      const payload = await response.json()
      setJobs(Array.isArray(payload.items) ? payload.items : [])
      setHistoryError('')
    } catch (reason) {
      setHistoryError(reason instanceof Error ? reason.message : 'Could not load your history.')
    } finally {
      setHistoryLoading(false)
    }

    try {
      const response = await fetch(`${API}/documents`, { headers })
      if (!response.ok) throw new Error('Could not load your PDF library.')
      const payload = await response.json()
      const available: Document[] = Array.isArray(payload) ? payload : (payload.items ?? [])
      setDocuments(available)
      setSelectedDocumentId(current => available.some(document => document.id === current) ? current : available[0]?.id ?? '')
      setDocumentsError('')
    } catch (reason) {
      setDocumentsError(reason instanceof Error ? reason.message : 'Could not load your PDF library.')
    }
  }

  async function refresh() {
    setHistoryLoading(true)
    await loadNotes()
  }

  useEffect(() => {
    void loadNotes()
    const timer = window.setInterval(() => void loadNotes(), 2500)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    const upload = jobs.find(job => job.id === pendingUploadJobId && job.status === 'succeeded')
    const documentId = upload?.result?.document_id
    if (typeof documentId === 'string') {
      setSelectedDocumentId(documentId)
      setPendingUploadJobId('')
    }
  }, [jobs, pendingUploadJobId])

  async function submit() {
    if (!selectedDocument) {
      setError('Upload or select a PDF before generating questions.')
      return
    }
    setBusy(true); setError('')
    try {
      const body = {
        document_id: selectedDocument.id,
        prompt: prompt || 'Create a short quiz from the selected PDF',
      }
      const response = await fetch(`${API}/jobs/generation`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-User-ID': 'local-user' }, body: JSON.stringify(body) })
      const data = await response.json()
      if (!response.ok) throw new Error(data.detail ?? 'Could not start your job.')
      setLoadingQuiz(true)
      setQuizView(true)
      const job = await waitForJob(data.id)
      if (job.status === 'failed') throw new Error(job.error || 'Could not create the quiz.')
      const built = Array.isArray(job.result?.questions) ? job.result.questions as Question[] : []
      if (!built.length) throw new Error('The selected PDF did not produce enough quiz questions.')
      setQuestions(built)
      setRequestedCount(typeof job.result?.requested_count === 'number' ? job.result.requested_count : built.length)
      setPublishedCount(typeof job.result?.published_count === 'number' ? job.result.published_count : built.length)
      setQuizTitle(selectedDocument.name || 'Practice quiz')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'API unavailable. Start the Quizora API and try again.')
    }
    finally { setBusy(false); setLoadingQuiz(false); await loadNotes() }
  }
  async function readFile(file?: File) {
    if (!file) return
    if (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')) {
      setBusy(true)
      setError('')
      try {
        const form = new FormData()
        form.append('file', file)
        const response = await fetch(`${API}/jobs/ingestion/upload`, {
          method: 'POST',
          headers: { 'X-User-ID': 'local-user' },
          body: form,
        })
        const data = await response.json()
        if (!response.ok) throw new Error(data.detail ?? 'Could not ingest the PDF.')
        setPendingUploadJobId(data.id)
        const uploadJob = await waitForJob(data.id)
        if (uploadJob.status === 'failed') {
          throw new Error(uploadJob.error || 'Could not process the PDF.')
        }
        const documentId = uploadJob.result?.document_id
        if (typeof documentId !== 'string') {
          throw new Error('PDF processing completed without creating a document.')
        }
        setSelectedDocumentId(documentId)
        setPendingUploadJobId('')
        setPage('dashboard')
        await refresh()
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : 'Could not ingest the PDF.')
      } finally {
        setBusy(false)
      }
      return
    }
  }
  const selectedDocument = documents.find(document => document.id === selectedDocumentId)

  function reviewJob(job: Job) {
    const built = job.result?.questions
    if (job.kind !== 'generation' || job.status !== 'succeeded' || !Array.isArray(built) || built.length === 0) return
    setQuestions(built as Question[])
    setRequestedCount(typeof job.result?.requested_count === 'number' ? job.result.requested_count : built.length)
    setPublishedCount(typeof job.result?.published_count === 'number' ? job.result.published_count : built.length)
    const documentName = job.result?.document_name
    setQuizTitle(typeof documentName === 'string' ? documentName : 'Practice quiz')
    setError('')
    setLoadingQuiz(false)
    setQuizView(true)
  }

  if (quizView) {
    return <QuizPage
      title={quizTitle}
      questions={questions}
      loading={loadingQuiz}
      error={error}
      requestedCount={requestedCount}
      publishedCount={publishedCount}
      onBack={() => { setQuizView(false); setError(''); setQuestions([]) }}
    />
  }
  return <div className={`app-shell${menuOpen ? ' menu-open' : ''}`}>
    <StaggeredMenu
      items={navigationItems}
      activeItem={page}
      onItemSelect={setPage}
      onOpenChange={setMenuOpen}
      position="left"
      colors={['#18202F', '#68748A', '#F14A00']}
      accentColor="#FB6C00"
      menuButtonColor="#18202F"
      openMenuButtonColor="#18202F"
      displaySocials={false}
      displayItemNumbering
      changeMenuColorOnOpen
      closeOnClickAway
      isFixed
    />
    <main className="main">
      <header className="topbar"><div className="profile"><span className="avatar">S</span><span>Student</span><ChevronDown size={14}/></div></header>
      <div className={`content ${page === 'dashboard' ? 'content-dashboard' : ''}`}>
        {page === 'dashboard'
          ? <div className="dashboard-study-group">
            <h1 className="dashboard-gradient-heading"><GradientText colors={['#FB6C00', '#F14A00', '#68748A', '#18202F']} animationSpeed={8} variant="flow" glow={0.15}>What would you like to learn today?</GradientText></h1>
            <label className="dashboard-prompt-label" htmlFor="prompt">Optional instructions for your questions</label>
            <section className="composer">
              <StarBorder
                as="div"
                className="study-composer-border"
                color="#FB6C00"
                trailColor="#F14A00"
                duration={5}
                direction="clockwise"
                stars={1}
                trailLength={0.25}
                thickness={1.2}
                radius={18}
                glow={0.35}
                hover="brighten"
                sparkle={false}
                theme="light"
                backgroundColor="#FFFFFF"
                textColor="#18202F"
                borderColor="#DCE1E6"
              >
                <div className="prompt-composer">
                  <textarea id="prompt" className="prompt-input" value={prompt} onChange={e => setPrompt(e.target.value)} placeholder="Tell Quizora what you'd like to practise..." rows={4} maxLength={4000}/>
                  <div className="prompt-meta"><span>{prompt.length}/4000</span></div>
                  <div className="composer-toolbar">
                    <div className="composer-source-actions">
                      <label className="composer-tool attach-tool" title="Upload a PDF from your device">
                        <Plus size={18}/><span>Add PDF</span>
                        <input type="file" accept=".pdf,application/pdf" disabled={busy} onChange={e => { void readFile(e.target.files?.[0]); e.target.value = '' }}/>
                      </label>
                      <div className="library-picker">
                        <button type="button" className="composer-tool" aria-haspopup="listbox" aria-expanded={libraryOpen} onClick={() => setLibraryOpen(open => !open)} disabled={busy}>
                          <BookOpen size={16}/><span>Library</span><ChevronDown size={14}/>
                        </button>
                        {libraryOpen && <div className="library-popover" role="listbox" aria-label="Choose a PDF from your library">
                          <strong>Your PDF library</strong>
                          {documentsError ? <p className="library-popover-message" role="alert">{documentsError}</p>
                            : documents.length ? documents.map(document => <button type="button" role="option" aria-selected={document.id === selectedDocumentId} key={document.id} onClick={() => { setSelectedDocumentId(document.id); setError(''); setLibraryOpen(false) }}>
                              <FileText size={15}/><span>{document.name || 'Untitled PDF'}</span>{document.id === selectedDocumentId && <Check size={14}/>}
                            </button>)
                              : <p className="library-popover-message">No PDFs uploaded yet.</p>}
                        </div>}
                      </div>
                      {selectedDocument && <div className="attachment-chip" title={selectedDocument.name || 'Untitled PDF'}>
                        <FileText size={15}/><span>{selectedDocument.name || 'Untitled PDF'}</span>
                        <button type="button" aria-label="Remove selected PDF" title="Remove selected PDF" disabled={busy} onClick={() => { setSelectedDocumentId(''); setError('') }}><X size={14}/></button>
                      </div>}
                    </div>
                    <button className="button primary generate-button" disabled={busy || !selectedDocument} onClick={() => void submit()}>
                      {busy ? <LoaderCircle className="spin" size={16}/> : <Sparkles size={16}/>}
                      {busy ? 'Generating…' : 'Generate Questions'} <ArrowUpRight size={15}/>
                    </button>
                  </div>
                </div>
              </StarBorder>
              {error && <div className="error" role="alert">{error}</div>}
            </section>
          </div>
          : <section className="welcome compact">
            <div>
              <div className="eyebrow">YOUR PERSONAL STUDY SPACE</div>
              <h1>{page === 'history' ? <>Your study <em>history.</em></> : <>Your PDF <em>library.</em></>}</h1>
              <p>{page === 'history' ? 'Pick up where you left off and review a quiz you have already generated.' : 'Choose a saved PDF to use in your next study session.'}</p>
            </div>
          </section>}
        {page === 'library' && <section className="library-page">
          {documentsError && <div className="error" role="alert">{documentsError}</div>}
          {documents.length ? <div className="note-grid">{documents.map(document => <article className="note-card" key={document.id}>
            <span className="note-icon"><FileText size={18}/></span><h2>{document.name || 'Untitled PDF'}</h2><small>Added {new Date(document.created_at).toLocaleDateString()}</small>
            <button className="button secondary" onClick={() => { setSelectedDocumentId(document.id); setError(''); setPage('dashboard') }}>Use this PDF <ArrowUpRight size={14}/></button>
          </article>)}</div> : !documentsError && <div className="library-empty"><div className="empty"><div className="empty-icon"><FileText size={19}/></div><div><strong>Your PDF library is empty</strong><small>Upload a PDF from the dashboard to get started.</small></div></div><button className="button primary inline" onClick={() => setPage('dashboard')}>Go to Dashboard <ArrowUpRight size={14}/></button></div>}
        </section>}
        {page === 'history' && <section className="history-page">
          <div className="history-heading"><div><span className="composer-kicker">PAST ACTIVITY</span><h2>Quiz generation history</h2></div><button className="button secondary inline" onClick={() => void refresh()} disabled={historyLoading}><RefreshCw size={14} className={historyLoading ? 'spin' : ''}/> Refresh</button></div>
          {historyError && <div className="error" role="alert">{historyError}<button onClick={() => void refresh()}>Try again</button></div>}
          {historyLoading ? <div className="history-state"><LoaderCircle className="spin" size={20}/> Loading your history…</div>
            : jobs.length > 0 ? <JobList jobs={jobs} onReview={reviewJob}/>
              : !historyError && <div className="empty"><div className="empty-icon"><Clock3 size={19}/></div><div><strong>No quiz activity yet</strong><small>Generated quizzes and their statuses will appear here.</small></div></div>}
        </section>}
        <footer>Made for curious minds <span>✳</span> Quizora · local preview</footer>
      </div>
    </main>
  </div>
}
function JobList({ jobs, onReview }: { jobs: Job[]; onReview?: (job: Job) => void }) {
  if (!jobs.length) return null
  return <div className="job-list">{jobs.map(job => {
    const questions = job.result?.questions
    const rejected = job.result?.rejected_by_verifier
    const documentName = job.result?.document_name
    const canReview = job.kind === 'generation' && job.status === 'succeeded' && Array.isArray(questions) && questions.length > 0
    return <div className="history-item" key={job.id}><div className="job-row"><div className={`job-icon ${job.kind}`}><FileText size={16}/></div><div className="job-info"><strong>{job.kind === 'ingestion' ? 'Study material added' : job.kind === 'generation' ? 'Quiz generation' : `${job.kind} job`}</strong><small>{new Date(job.created_at).toLocaleString()}{typeof documentName === 'string' ? ` · ${documentName}` : ''}</small></div><span className={`status ${job.status}`}>{job.status === 'succeeded' ? 'Ready' : job.status}</span>{canReview && onReview && <button className="review-job" onClick={() => onReview(job)}>Review quiz <ArrowUpRight size={14}/></button>}{job.error && <small className="job-error">{job.error}</small>}</div>{Array.isArray(questions) && questions.length > 0 && <div className="quiz-results">{questions.map((item, index) => {
      const question = item as { question?: string; options?: string[]; answer?: string; explanation?: string; difficulty?: string; evidence?: { page_number?: number; start_char?: number; end_char?: number; text?: string } }
      return <details key={`${job.id}-${index}`}><summary>{index + 1}. {question.question}</summary>
        {Array.isArray(question.options) && <ol>{question.options.map((option, optionIndex) => <li key={`${job.id}-${index}-${optionIndex}`}>{option}</li>)}</ol>}
        <p><strong>Answer:</strong> {question.answer}</p>
        {question.explanation && <p>{question.explanation}</p>}
        {question.evidence && <><small>Page {question.evidence.page_number}, characters {question.evidence.start_char}-{question.evidence.end_char} · {question.difficulty} · rule-checked against source</small>{question.evidence.text && <blockquote className="source-evidence">{question.evidence.text}</blockquote>}</>}
      </details>
    })}</div>}
    {Array.isArray(rejected) && rejected.length > 0 && <div className="rejected-results"><strong>Rejected by Verifier</strong>{rejected.map((item, index) => {
      const entry = item as { question?: string; reason?: string; attempts?: number }
      return <p key={`${job.id}-rejected-${index}`}>{entry.question || 'Question withheld'} — {entry.reason} ({entry.attempts} attempts)</p>
    })}</div>}</div>
  })}</div>
}

async function waitForJob(jobId: string): Promise<Job> {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    const response = await fetch(`${API}/jobs/${jobId}`, { headers: { 'X-User-ID': 'local-user' } })
    const job = await response.json() as Job
    if (job.status === 'succeeded' || job.status === 'failed') return job
    await new Promise(resolve => window.setTimeout(resolve, 500))
  }
  throw new Error('The quiz is taking too long. Please try again.')
}

function QuizPage({ title, questions, loading, error, requestedCount, publishedCount, onBack }: {
  title: string
  questions: Question[]
  loading: boolean
  error: string
  requestedCount: number
  publishedCount: number
  onBack: () => void
}) {
  const [index, setIndex] = useState(0)
  const [finished, setFinished] = useState(false)
  const [picks, setPicks] = useState<Record<number, string>>({})
  const score = questions.reduce((total, item, questionIndex) => total + (picks[questionIndex] === item.answer ? 1 : 0), 0)
  const question = questions[index]
  const picked = question ? picks[index] : undefined
  const answered = Boolean(picked)

  useEffect(() => { setIndex(0); setPicks({}); setFinished(false) }, [questions])

  return <div className="quiz-page">
    <header className="quiz-top">
      <button className="back-link" onClick={onBack}><ArrowLeft size={16}/> Back</button>
      <strong>{title}</strong>
      <div className="quiz-header-meta">
        {Object.keys(picks).length > 0 && <span className="quiz-score">Score {score}/{Object.keys(picks).length}</span>}
        <span>{questions.length ? `${index + 1} / ${questions.length}` : 'Quiz'}</span>
      </div>
    </header>
    <main className="quiz-stage">
      {loading && <div className="flashcard loading-card"><LoaderCircle className="spin" size={28}/><h2>Building your quiz</h2><p>Reading the selected PDF and checking source evidence.</p></div>}
      {!loading && error && <div className="flashcard"><h2>Could not make a quiz</h2><p className="quiz-error">{error}</p><button className="button primary inline" onClick={onBack}>Back to notes</button></div>}
      {!loading && !error && finished && <section className="quiz-review">
        <div className="review-heading">
          <span className="question-kicker">Quiz complete</span>
          <h1>Review your answers</h1>
          <div className="review-score"><strong>{score}</strong><span>out of {questions.length} correct</span></div>
        </div>
        <div className="review-list">
          {questions.map((item, reviewIndex) => {
            const userAnswer = picks[reviewIndex]
            const isCorrect = userAnswer === item.answer
            return <article className="review-card" key={`${item.question}-${reviewIndex}`}>
              <div className="review-card-heading">
                <span className={`review-status ${isCorrect ? 'correct' : 'wrong'}`}>{isCorrect ? 'Correct' : 'Incorrect'}</span>
                <span>Question {reviewIndex + 1}</span>
              </div>
              <h2>{item.question}</h2>
              <p><strong>Your answer:</strong> <span className={isCorrect ? 'text-correct' : 'text-wrong'}>{userAnswer || 'Not answered'}</span></p>
              <p><strong>Correct answer:</strong> <span className="text-correct">{item.answer}</span></p>
              {item.explanation && <div className="review-explanation"><strong>Explanation</strong><p>{item.explanation}</p></div>}
              {item.evidence?.text && <blockquote>Source: {item.evidence.text}{item.evidence.page_number ? ` — page ${item.evidence.page_number}` : ''}</blockquote>}
            </article>
          })}
        </div>
        <div className="review-actions"><button className="button secondary inline" onClick={onBack}><ArrowLeft size={15}/> Back to study studio</button></div>
      </section>}
      {!loading && !error && !finished && question && <article className="flashcard">
        {publishedCount < requestedCount && <p className="partial-result">Only {publishedCount} source-verified questions could be generated from this PDF.</p>}
        <p className="question-kicker">Question {index + 1}</p>
        <h2>{question.question}</h2>
        <div className="quiz-progress" aria-label={`Question ${index + 1} of ${questions.length}`}><span style={{ width: `${((index + 1) / questions.length) * 100}%` }}/></div>
        <div className="choices">{question.options.map((option, optionIndex) => {
          const isPick = picked === option
          const isCorrect = option === question.answer
          const tone = answered && isCorrect ? 'correct' : answered && isPick ? 'wrong' : ''
          return <button key={option} className={`choice ${tone}`} disabled={answered} onClick={() => setPicks(current => ({ ...current, [index]: option }))}><span className="choice-letter">{String.fromCharCode(65 + optionIndex)}</span><span className="choice-text">{option}</span>{answered && isCorrect && <Check size={18}/>}</button>
        })}</div>
        {answered && <div className={`answer-panel ${picked === question.answer ? 'answer-correct' : 'answer-wrong'}`}>
          <p className="answer-status"><strong>{picked === question.answer ? 'Correct!' : 'Not quite.'}</strong></p>
          <p><strong>Correct answer:</strong> {question.answer}</p>
          {question.explanation && <p>{question.explanation}</p>}
          {question.evidence?.text && <blockquote>From your notes{question.evidence.page_number ? `, page ${question.evidence.page_number}` : ''}: {question.evidence.text}</blockquote>}
        </div>}
        <div className="quiz-nav">
          <button className="button secondary inline" disabled={index === 0} onClick={() => setIndex(index - 1)}><ArrowLeft size={15}/> Previous</button>
          {index < questions.length - 1
            ? <button className="button primary inline" onClick={() => setIndex(index + 1)}>Next <ArrowRight size={15}/></button>
            : <button className="button primary inline" onClick={() => setFinished(true)}>Finish <Check size={15}/></button>}
        </div>
      </article>}
    </main>
  </div>
}
