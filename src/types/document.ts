export type DocumentStatus = 'در انتظار بررسی' | 'معتبر' | 'اصلاح‌شده' | 'منسوخ' | 'نامشخص'

export interface LegalProvision {
  id: string
  number: string
  heading?: string
  officialText: string
  notes?: string
}

export interface DocumentRelation {
  documentId: string
  relation: 'اصلاح می‌کند' | 'اصلاح شده توسط' | 'نسخ می‌کند' | 'نسخ شده توسط' | 'مرتبط با' | 'مستند به'
  note?: string
}

export interface LegalDocument {
  id: string
  title: string
  category: string
  type: string
  issuingAuthority: string
  number: string
  issuedAt: string
  effectiveStatus: DocumentStatus
  sourceUrl: string
  officialText: string
  explanatoryText: string
  analysis: string
  tags: string[]
  isSample: boolean
  /** Publication and validity metadata; populate only from a verified source. */
  publicationDate?: string
  publicationReference?: string
  effectiveFrom?: string
  effectiveTo?: string
  sourceName?: string
  sourceVerifiedAt?: string
  /** Article-level text remains separate from commentary. */
  provisions?: LegalProvision[]
  /** Links to amending, repealing, and related documents by stable document ID. */
  relations?: DocumentRelation[]
}
