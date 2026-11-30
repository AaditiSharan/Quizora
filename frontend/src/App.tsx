import { lazy, Suspense, useEffect, useState } from 'react'
import { ArrowUpRight, BookOpen, Check, ChevronDown, CircleHelp, FileText, LoaderCircle, Sparkles, UploadCloud } from 'lucide-react'
import './results.css'

const PdfViewer = lazy(() => import('./PdfViewer'))
const API = import.meta.env.VITE_API_URL ?? 'http://localhost:8000'
type Job = { id: string; kind: string; status: string; progress: number; result?: Record<string, unknown> | null; error?: string | null; created_at: string }
type Document = { id: string; name: string; created_at: string; character_count: number }

export default function App() {
  const [prompt, setPrompt] = useState('')
  const [jobs, setJobs] = useState<Job[]>([])
  const [documents, setDocuments] = useState<Document[]>([])
  const [selectedDocumentId, setSelectedDocumentId] = useState('')
  const [pendingUploadJobId, setPendingUploadJobId] = useState('')
  const [itemCount, setItemCount] = useState(10)
  const [difficulty, setDifficulty] = useState<'mixed' | 'easy' | 'medium' | 'hard'>('mixed')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [tab, setTab] = useState<'create' | 'library'>('create')

  async function refresh() {
    try {
      const headers = { 'X-User-ID': 'local-user' }
      const [jobResponse, documentResponse] = await Promise.all([
        fetch(`${API}/jobs?limit=20`, { headers }),
        fetch(`${API}/documents?limit=100`, { headers }),
      ])
      if (jobResponse.ok) setJobs((await jobResponse.json()).items)
      if (documentResponse.ok) {
        const available: Document[] = await documentResponse.json()
        setDocuments(available)
        setSelectedDocumentId(current => available.some(document => document.id === current) ? current : available[0]?.id ?? '')
      }
    } catch { /* The dashboard remains usable while the API starts. */ }
  }
  useEffect(() => { void refresh(); const timer = window.setInterval(() => void refresh(), 2500); return () => clearInterval(timer) }, [])

  useEffect(() => {
    const upload = jobs.find(job => job.id === pendingUploadJobId && job.status === 'succeeded')
    const documentId = upload?.result?.document_id
    if (typeof documentId === 'string') {
      setSelectedDocumentId(documentId)
      setPendingUploadJobId('')
    }
  }, [jobs, pendingUploadJobId])

  async function submit() {
    if (!selectedDocumentId) {
      setError('Upload or select a PDF before generating a quiz.')
      return
    }
    setBusy(true); setError('')
    try {
      const body = {
        document_id: selectedDocumentId,
        prompt: prompt || 'Create a short quiz from the selected PDF',
        item_count: itemCount,
        difficulty,
      }
      const response = await fetch(`${API}/jobs/generation`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-User-ID': 'local-user' }, body: JSON.stringify(body) })
      const data = await response.json()
      if (!response.ok) throw new Error(data.detail ?? 'Could not start your job.')
      setPrompt('')
      await refresh()
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'API unavailable. Start the Quizora API and try again.') }
    finally { setBusy(false) }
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
        setTab('create')
        await refresh()
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : 'Could not ingest the PDF.')
      } finally {
        setBusy(false)
      }
      return
    }
    setError('Please choose a PDF file.')
  }
  const completed = jobs.filter(j => j.status === 'succeeded').length
  const active = jobs.filter(j => j.status === 'running' || j.status === 'queued').length
  const selectedDocument = documents.find(document => document.id === selectedDocumentId)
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
          <div className="panel source-panel"><div className="panel-heading"><div><span className="step">01</span><h2>Choose your PDF</h2></div><span className="optional">SOURCE</span></div><p className="muted">Each quiz uses one PDF only. Upload a document or choose one from your library.</p>
            <label className="dropzone"><UploadCloud size={21}/><strong>Upload a PDF</strong><span>PDF files up to 25 MB</span><input type="file" accept=".pdf,application/pdf" onChange={e => void readFile(e.target.files?.[0])}/></label>
            <label className="document-select" htmlFor="selected-document">YOUR DOCUMENTS</label>
            <select id="selected-document" value={selectedDocumentId} onChange={event => setSelectedDocumentId(event.target.value)} disabled={!documents.length}>
              {!documents.length && <option value="">No PDFs uploaded yet</option>}
              {documents.map(document => <option key={document.id} value={document.id}>{document.name}</option>)}
            </select>
            {selectedDocument && <div className="selected-document"><FileText size={15}/><span>Selected PDF: <strong>{selectedDocument.name}</strong></span></div>}
            <Suspense fallback={<div className="pdf-placeholder">Loading viewer…</div>}><PdfViewer/></Suspense>
          </div>
          <div className="panel quiz-panel"><div className="panel-heading"><div><span className="step">02</span><h2>Create a quiz</h2></div><span className="label-pill"><Sparkles size={12}/> GROUNDED IN YOUR PDF</span></div><p className="muted">Choose what to practice, the question count and difficulty.</p><div className="prompt-box"><label htmlFor="prompt">WHAT WOULD YOU LIKE TO PRACTICE?</label><textarea id="prompt" value={prompt} onChange={e => setPrompt(e.target.value)} placeholder="e.g. Compare the key concepts…" rows={4}/><div className="prompt-foot"><span>One selected PDF is used as the source.</span><span>{prompt.length}/4000</span></div></div><div className="quiz-settings"><label>QUESTIONS<select value={itemCount} onChange={event => setItemCount(Number(event.target.value))}>{[5, 10, 15, 20].map(value => <option key={value} value={value}>{value}</option>)}</select></label><label>DIFFICULTY<select value={difficulty} onChange={event => setDifficulty(event.target.value as typeof difficulty)}><option value="mixed">Mixed</option><option value="easy">Easy</option><option value="medium">Medium</option><option value="hard">Hard</option></select></label></div><button className="button primary" disabled={busy || !selectedDocumentId} onClick={() => void submit()}>{busy ? <LoaderCircle className="spin" size={16}/> : <Sparkles size={16}/>} Generate quiz <ArrowUpRight size={15}/></button><div className="privacy"><Check size={13}/> Your documents stay private to your workspace.</div></div>
        </section> : <section className="panel library-panel"><div className="panel-heading"><div><span className="step">◉</span><h2>Your PDFs</h2></div></div>{documents.length ? <div className="document-list">{documents.map(document => <button key={document.id} className={`document-row ${selectedDocumentId === document.id ? 'selected' : ''}`} onClick={() => { setSelectedDocumentId(document.id); setTab('create') }}><FileText size={17}/><span><strong>{document.name}</strong><small>{document.character_count.toLocaleString()} characters · {new Date(document.created_at).toLocaleDateString()}</small></span></button>)}</div> : <p className="muted">No PDFs uploaded yet.</p>}<h3>Recent activity</h3><JobList jobs={jobs}/></section>}
        {error && <div className="error">{error}</div>}
        <section className="activity"><div className="activity-heading"><div><span className="step">03</span><h2>Recent activity</h2></div><button onClick={() => void refresh()}>View all <ArrowUpRight size={14}/></button></div><JobList jobs={jobs.slice(0, 4)}/></section>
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
    return <div key={job.id}><div className="job-row"><div className={`job-icon ${job.kind}`}><FileText size={16}/></div><div className="job-info"><strong>{job.kind === 'ingestion' ? 'Study material added' : job.kind === 'generation' ? 'Quiz generation' : `${job.kind} job`}</strong><small>{new Date(job.created_at).toLocaleString()}</small></div><span className={`status ${job.status}`}>{job.status === 'succeeded' ? 'Ready' : job.status}</span>{job.error && <small className="job-error">{job.error}</small>}</div>    {Array.isArray(questions) && questions.length > 0 && <div className="quiz-results">{typeof job.result?.document_name === 'string' && <div className="quiz-source">Quiz source: <strong>{job.result.document_name}</strong></div>}{questions.map((item, index) => {
      const question = item as { question?: string; options?: string[]; answer?: string; explanation?: string; difficulty?: string; evidence?: { page_number?: number; start_char?: number; end_char?: number; text?: string } }
      return <details key={`${job.id}-${index}`}><summary>{index + 1}. {question.question}</summary>
        {Array.isArray(question.options) && <ol>{question.options.map((option, optionIndex) => <li key={`${job.id}-${index}-${optionIndex}`}>{option}</li>)}</ol>}
        <p><strong>Answer:</strong> {question.answer}</p>
        {question.explanation && <p>{question.explanation}</p>}
        {question.evidence && <><small>Page {question.evidence.page_number}, characters {question.evidence.start_char}-{question.evidence.end_char} · {question.difficulty} · rule-checked against source</small>{question.evidence.text && <blockquote className="source-evidence">{question.evidence.text}</blockquote>}</>}
      </details>
    })}</div>}
    {Array.isArray(rejected) && rejected.length > 0 && <div className="rejected-results"><strong>Rejected by Verifier · {rejected.reduce((total, item) => total + Number((item as { count?: number }).count ?? 1), 0)} withheld</strong>{rejected.map((item, index) => {
      const entry = item as { reason?: string; count?: number; examples?: string[] }
      return <p key={`${job.id}-rejected-${index}`}>{entry.reason} · {entry.count ?? 1} question(s){entry.examples?.[0] ? ` (e.g. “${entry.examples[0]}”)` : ''}</p>
    })}</div>}</div>
  })}</div>
}
