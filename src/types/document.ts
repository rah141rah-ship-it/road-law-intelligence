export type DocumentStatus = 'در انتظار بررسی' | 'معتبر' | 'اصلاح‌شده' | 'منسوخ' | 'نامشخص'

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
}
