export type Difficulty = 'mixed' | 'easy' | 'medium' | 'hard'

export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed'

export type JobKind = 'ingestion' | 'generation' | 'verification' | 'benchmark'

export type DocumentSummary = {
  id: string
  name: string | null
  preview: string
  created_at: string
}

export type Evidence = {
  document_id?: string
  page_number?: number
  start_char?: number
  end_char?: number
  text?: string
}

export type Question = {
  question: string
  options: string[]
  answer: string
  explanation?: string
  difficulty?: 'easy' | 'medium' | 'hard'
  evidence?: Evidence
}

export type Rejection = {
  reason: string
  count?: number
  examples?: string[]
}

export type GenerationResult = {
  questions?: Question[]
  rejected_by_verifier?: Rejection[]
  document_id?: string
  document_name?: string
  requested_count?: number
  published_count?: number
  verification?: string
  [key: string]: unknown
}

export type Job = {
  id: string
  kind: JobKind
  status: JobStatus
  progress: number
  result?: GenerationResult | null
  error?: string | null
  owner_id?: string
  created_at: string
  updated_at?: string
}

export type JobPage = {
  items: Job[]
  total: number
  limit: number
  offset: number
}

export type DocumentPage = {
  items: DocumentSummary[]
}
