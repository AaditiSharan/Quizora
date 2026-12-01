import { lazy, Suspense, useEffect, useState } from 'react'
import { ArrowLeft, ArrowRight, ArrowUpRight, BookOpen, Check, ChevronDown, CircleHelp, FileText, LoaderCircle, Plus, Sparkles, UploadCloud } from 'lucide-react'
import './results.css'

const PdfViewer = lazy(() => import('./PdfViewer'))
const API = import.meta.env.VITE_API_URL ?? 'http://localhost:8000'
type Job = { id: string; kind: string; status: string; progress: number; result?: Record<string, unknown> | null; error?: string | null; created_at: string }
type Document = { id: string; name: string | null; preview: string; created_at: string }
type Question = { question: string; options: string[]; answer: string; explanation?: string; difficulty?: string; evidence?: { page_number?: number; start_char?: number; end_char?: number; text?: string } }

export default function App() {
  const [tab, setTab] = useState<'create' | 'library'>('create')
  const [error, setError] = useState('')
  const [text, setText] = useState('')
  const [prompt, setPrompt] = useState('')
  const [jobs, setJobs] = useState<Job[]>([])
  const [documents, setDocuments] = useState<Document[]>([])
  const [selectedDocumentId, setSelectedDocumentId] = useState('')
  const [pendingUploadJobId, setPendingUploadJobId] = useState('')
  const [itemCount, setItemCount] = useState(10)
  const [difficulty, setDifficulty] = useState<'mixed' | 'easy' | 'medium' | 'hard'>('mixed')
  const [busy, setBusy] = useState(false)
  const [quizTitle, setQuizTitle] = useState('Practice quiz')
  const [questions, setQuestions] = useState<Question[]>([])
  const [loadingQuiz, setLoadingQuiz] = useState(false)
  const [quizView, setQuizView] = useState(false)
  const [publishedCount, setPublishedCount] = useState(0)
  const [requestedCount, setRequestedCount] = useState(0)

  async function loadNotes() {
    try {
      const headers = { 'X-User-ID': 'local-user' }
      const [jobResponse, documentResponse] = await Promise.all([
        fetch(`${API}/jobs?limit=20`, { headers }),
        fetch(`${API}/documents`, { headers }),
      ])
      if (jobResponse.ok) setJobs((await jobResponse.json()).items)
      if (documentResponse.ok) {
        const payload = await documentResponse.json()
        const available: Document[] = Array.isArray(payload) ? payload : (payload.items ?? [])
        setDocuments(available)
        setSelectedDocumentId(current => available.some(document => document.id === current) ? current : available[0]?.id ?? '')
      }
    } catch { /* The dashboard remains usable while the API starts. */ }
  }

  async function refresh() {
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

  async function submit(kind: 'ingestion' | 'generation') {
    if (kind === 'generation' && !selectedDocumentId) {
      setError('Upload or select a PDF before generating a quiz.')
      return
    }
    setBusy(true); setError('')
    try {
      const body = kind === 'ingestion'
        ? { text, document_name: 'Study notes' }
        : {
            document_id: selectedDocumentId,
            prompt: prompt || 'Create a short quiz from the selected PDF',
            item_count: itemCount,
            difficulty,
          }
      const response = await fetch(`${API}/jobs/${kind}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-User-ID': 'local-user' }, body: JSON.stringify(body) })
      const data = await response.json()
      if (!response.ok) throw new Error(data.detail ?? 'Could not start your job.')
      if (kind === 'ingestion') {
        setText('')
      } else {
        setLoadingQuiz(true)
        setQuizView(true)
        const job = await waitForJob(data.id)
        if (job.status === 'failed') throw new Error(job.error || 'Could not create the quiz.')
        const built = Array.isArray(job.result?.questions) ? job.result.questions as Question[] : []
        if (!built.length) throw new Error('The selected PDF did not produce enough quiz questions.')
        setQuestions(built)
        setRequestedCount(typeof job.result?.requested_count === 'number' ? job.result.requested_count : itemCount)
        setPublishedCount(typeof job.result?.published_count === 'number' ? job.result.published_count : built.length)
        setQuizTitle(selectedDocument?.name || 'Practice quiz')
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'API unavailable. Start the Quizora API and try again.')
      if (quizView) setLoadingQuiz(false)
    }
    finally { setBusy(false); setLoadingQuiz(false); await refresh() }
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
        setTab('create')
        await refresh()
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : 'Could not ingest the PDF.')
      } finally {
        setBusy(false)
      }
      return
    }
    setText(await file.text())
  }
  const completed = jobs.filter(j => j.status === 'succeeded').length
  const active = jobs.filter(j => j.status === 'running' || j.status === 'queued').length
  const visibleJobs = jobs.filter(j => j.status !== 'failed')
  const selectedDocument = documents.find(document => document.id === selectedDocumentId)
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
  return <div className="app-shell">
    <aside className="sidebar">
      <a className="brand" href="#"><span className="brand-mark"><Sparkles size={17}/></span>quizora<span className="brand-dot">.</span></a>
      <div className="workspace-label">WORKSPACE</div>
      <button className={`nav-item ${tab === 'create' ? 'selected' : ''}`} onClick={() => setTab('create')}><Sparkles size={17}/> Study studio</button>
      <button className={`nav-item ${tab === 'library' ? 'selected' : ''}`} onClick={() => setTab('library')}><BookOpen size={17}/> My library</button>
      <div className="side-bottom"><div className="help-icon"><CircleHelp size={17}/></div><div><strong>Need a hand?</strong><small>Explore your study workflow</small></div><ArrowUpRight size={14}/></div>
    </aside>
    <main className="main">
      <header className="topbar"><div className="crumb">Workspace <span>/</span> {tab === 'create' ? 'Study studio' : 'My library'}</div><div className="profile"><span className="avatar">S</span><span>Student</span><ChevronDown size={14}/></div></header>
      <div className="content">
        <section className="welcome"><div><div className="eyebrow"><span className="sparkle-small">✳</span> YOUR PERSONAL STUDY SPACE</div><h1>{tab === 'create' ? <>Make learning<br/><em>stick.</em></> : <>Your study<br/><em>library.</em></>}</h1><p>Turn your notes into understanding. Add a source, and Quizora will help you make it count.</p></div><div className="welcome-art"><div className="art-ring ring-one"></div><div className="art-ring ring-two"></div><div className="art-card"><Sparkles size={26}/><b>Learn<br/>something<br/><i>today.</i></b><small>One step at a time</small></div><span className="art-star">✳</span><span className="art-dot"></span></div></section>
        <section className="stats"><div><span className="stat-icon violet"><FileText size={17}/></span><div><strong>{jobs.length}</strong><small>Recent activities</small></div></div><div><span className="stat-icon green"><Check size={17}/></span><div><strong>{completed}</strong><small>Ready to review</small></div></div><div><span className="stat-icon amber"><LoaderCircle size={17}/></span><div><strong>{active}</strong><small>In progress</small></div></div></section>
        {tab === 'create' ? <section className="create-grid">
          <div className="panel source-panel">
            <div className="panel-heading"><div><span className="step">01</span><h2>Choose your PDF</h2></div><span className="optional">SOURCE</span></div>
            <p className="muted">Upload a PDF or select one you already added.</p>
            <label className="dropzone"><UploadCloud size={21}/><strong>{busy ? 'Uploading…' : <>Upload a PDF</>}</strong><span>PDF files up to 25 MB</span><input type="file" accept=".pdf,application/pdf" disabled={busy} onChange={e => { void readFile(e.target.files?.[0]); e.target.value = '' }}/></label>
            <label className="document-select" htmlFor="selected-document">YOUR PDFS</label>
            <select id="selected-document" value={selectedDocumentId} onChange={event => setSelectedDocumentId(event.target.value)} disabled={!documents.length}>
              {!documents.length && <option value="">No PDFs uploaded yet</option>}
              {documents.map(document => <option key={document.id} value={document.id}>{document.name || 'Untitled PDF'}</option>)}
            </select>
            {selectedDocument && <div className="selected-document"><FileText size={15}/><span>Selected PDF: <strong>{selectedDocument.name || 'Untitled PDF'}</strong></span></div>}
            <Suspense fallback={<div className="pdf-placeholder">Loading viewer…</div>}><PdfViewer/></Suspense>
          </div>
          <div className="panel quiz-panel"><div className="panel-heading"><div><span className="step">02</span><h2>Create a quiz</h2></div><span className="label-pill"><Sparkles size={12}/> GROUNDED IN YOUR PDF</span></div>
            <p className="muted">Generate a quiz from the selected PDF.</p>
            <div className="prompt-box"><label htmlFor="prompt">WHAT WOULD YOU LIKE TO PRACTICE?</label><textarea id="prompt" value={prompt} onChange={e => setPrompt(e.target.value)} placeholder="e.g. Compare the key concepts…" rows={4}/><div className="prompt-foot"><span>One selected PDF is used as the source.</span><span>{prompt.length}/4000</span></div></div>
            <div className="quiz-settings">
              <label>QUESTIONS<select value={itemCount} onChange={event => setItemCount(Number(event.target.value))}>{[5, 10, 15, 20].map(value => <option key={value} value={value}>{value}</option>)}</select></label>
              <label>DIFFICULTY<select value={difficulty} onChange={event => setDifficulty(event.target.value as typeof difficulty)}><option value="mixed">Mixed</option><option value="easy">Easy</option><option value="medium">Medium</option><option value="hard">Hard</option></select></label>
            </div>
            <button className="button primary" disabled={busy || !selectedDocumentId} onClick={() => void submit('generation')}>{busy ? <LoaderCircle className="spin" size={16}/> : <Sparkles size={16}/>} Generate quiz <ArrowUpRight size={15}/></button>
            <div className="privacy"><Check size={13}/> Your documents stay private to your workspace.</div>
          </div>
        </section> : <section className="panel library-panel"><div className="panel-heading"><div><span className="step">◉</span><h2>Recent activity</h2></div></div><JobList jobs={visibleJobs}/></section>}
        {error && <div className="error">{error}</div>}
        <section className="activity"><div className="activity-heading"><div><span className="step">03</span><h2>Recent activity</h2></div><button onClick={() => void refresh()}>View all <ArrowUpRight size={14}/></button></div><JobList jobs={visibleJobs.slice(0, 4)}/></section>
        <footer>Made for curious minds <span>✳</span> Quizora · local preview</footer>
      </div>
    </main>
  </div>
}
function JobList({ jobs }: { jobs: Job[] }) {
  if (!jobs.length) return <div className="empty"><div className="empty-icon"><FileText size={19}/></div><div><strong>Your study journey starts here</strong><small>Add material or create a quiz to see your recent activity.</small></div></div>
  return <div className="job-list">{jobs.map(job => {
    const questions = job.result?.questions
    const rejected = job.result?.rejected_by_verifier
    return <div key={job.id}><div className="job-row"><div className={`job-icon ${job.kind}`}><FileText size={16}/></div><div className="job-info"><strong>{job.kind === 'ingestion' ? 'Study material added' : job.kind === 'generation' ? 'Quiz generation' : `${job.kind} job`}</strong><small>{new Date(job.created_at).toLocaleString()}</small></div><span className={`status ${job.status}`}>{job.status === 'succeeded' ? 'Ready' : job.status}</span>{job.error && <small className="job-error">{job.error}</small>}</div>{Array.isArray(questions) && questions.length > 0 && <div className="quiz-results">{questions.map((item, index) => {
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
