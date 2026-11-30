import type { ReactElement } from 'react'
import type { LucideIcon } from 'lucide-react'

export type MenuItem = {
  label: string
  value: string
  icon: LucideIcon
}

type StaggeredMenuProps = {
  position?: 'left' | 'right'
  items: MenuItem[]
  activeValue: string
  onNavigate: (value: string) => void
  documents: Array<{
    id: string
    name: string
    created_at: string
    preview: string
  }>
  documentsLoading: boolean
  documentsError: string
  selectedDocumentId: string
  uploadStatus: string
  uploadError: string
  onSelectDocument: (id: string) => void
  onUploadPdf: () => void
}

declare function StaggeredMenu(props: StaggeredMenuProps): ReactElement

export default StaggeredMenu
