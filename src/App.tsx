import { useEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEvent, FormEvent } from 'react'
import {
  Activity, Archive, ArrowUpLeft, BookOpen, Bot, CheckCircle2, ChevronDown,
  CircleHelp, Download, FilePlus2, FileText, Filter, Gavel, Menu, Search, ShieldCheck,
  Sparkles, Upload, X,
} from 'lucide-react'
import { categories } from './data/categories'
import { sampleDocuments } from './data/sampleDocuments'
import type { LegalDocument } from './types/document'

const STORAGE_KEY = 'road-law-intelligence.documents.v1'

function loadDocuments(): LegalDocument[] {
  try {
    const stored = localStorage.getItem(STORAGE_KEY)
    if (!stored) return sampleDocuments
    const parsed: unknown = JSON.parse(stored)
    if (Array.isArray(parsed)) return parsed as LegalDocument[]
  } catch {
    // Use sample records if browser storage is unavailable or malformed.
  }
  return sampleDocuments
}


function isLegalDocument(value: unknown): value is LegalDocument {
  if (!value || typeof value !== 'object') return false
  const doc = value as Partial<LegalDocument>
  return typeof doc.id === 'string'
    && typeof doc.title === 'string'
    && typeof doc.category === 'string'
    && typeof doc.type === 'string'
    && typeof doc.issuingAuthority === 'string'
    && typeof doc.number === 'string'
    && typeof doc.issuedAt === 'string'
    && typeof doc.effectiveStatus === 'string'
    && typeof doc.sourceUrl === 'string'
    && typeof doc.officialText === 'string'
    && typeof doc.explanatoryText === 'string'
    && typeof doc.analysis === 'string'
    && Array.isArray(doc.tags)
    && typeof doc.isSample === 'boolean'
}

function App() {
  const [documents, setDocuments] = useState<LegalDocument[]>(loadDocuments)
  const [query, setQuery] = useState('')
  const [activeCategory, setActiveCategory] = useState<string>('همه اسناد')
  const [selected, setSelected] = useState<LegalDocument | null>(null)
  const [showAdd, setShowAdd] = useState(false)
  const [mobileMenu, setMobileMenu] = useState(false)
  const [backupMessage, setBackupMessage] = useState('')
  const backupInput = useRef<HTMLInputElement>(null)
  const [draftTitle, setDraftTitle] = useState('')
  const [draftCategory, setDraftCategory] = useState('قوانین و مقررات بالادستی')
  const [draftAuthority, setDraftAuthority] = useState('')
  const [draftSource, setDraftSource] = useState('')
  const [backendState, setBackendState] = useState<'local' | 'connecting' | 'connected' | 'unavailable'>('local')

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(documents))
    } catch {
      // The app remains usable if browser storage is disabled or full.
    }
  }, [documents])

  useEffect(() => {
    const apiBaseUrl = import.meta.env.VITE_API_BASE_URL?.trim().replace(/\\/+$/, '')
    if (!apiBaseUrl) {
      setBackendState('local')
      return
    }

    const controller = new AbortController()
    setBackendState('connecting')

    async function loadFromApi() {
      try {
        const response = await fetch(`${apiBaseUrl}/api/v1/documents?limit=100`, {
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        })
        if (!response.ok) throw new Error(`API request failed: ${response.status}`)
        const payload: unknown = await response.json()
        if (!payload || typeof payload !== 'object' || !Array.isArray((payload as { items?: unknown }).items)) {
          throw new Error('Invalid API response')
        }
        const rows = (payload as { items: unknown[] }).items
        if (!rows.every(isLegalDocument)) throw new Error('Invalid document data from API')
        setDocuments(rows)
        setBackendState('connected')
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') return
        setBackendState('unavailable')
      }
    }

    void loadFromApi()
    return () => controller.abort()
  }, [])

  const dashboardStats = [
    { label: 'پرونده‌های ثبت‌شده', value: documents.length, icon: Archive, note: 'نمونه و پیش‌نویس' },
    { label: 'دسته‌بندی تخصصی', value: categories.length - 1, icon: BookOpen, note: 'موضوعات سامانه' },
    { label: 'اسناد تأییدشده', value: documents.filter((doc) => doc.effectiveStatus === 'معتبر' && !doc.isSample).length, icon: ShieldCheck, note: 'پس از راستی‌آزمایی' },
    { label: 'نیازمند بررسی', value: documents.filter((doc) => doc.effectiveStatus === 'در انتظار بررسی' || doc.effectiveStatus === 'نامشخص').length, icon: Activity, note: 'در صف بررسی' },
  ]

  const filtered = useMemo(() => documents.filter((doc) => {
    const matchesCategory = activeCategory === 'همه اسناد' || doc.category === activeCategory
    const haystack = [doc.title, doc.issuingAuthority, doc.number, doc.category, ...doc.tags].join(' ').toLocaleLowerCase('fa')
    return matchesCategory && haystack.includes(query.trim().toLocaleLowerCase('fa'))
  }), [documents, activeCategory, query])

  function exportBackup() {
    const payload = JSON.stringify({ schemaVersion: 1, exportedAt: new Date().toISOString(), documents }, null, 2)
    const blob = new Blob([payload], { type: 'application/json;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `road-law-intelligence-backup-${new Date().toISOString().slice(0, 10)}.json`
    link.click()
    URL.revokeObjectURL(url)
    setBackupMessage('فایل پشتیبان آماده شد.')
  }

  async function importBackup(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    if (!file) return
    try {
      const parsed: unknown = JSON.parse(await file.text())
      const rows = Array.isArray(parsed) ? parsed : (parsed as { documents?: unknown })?.documents
      if (!Array.isArray(rows) || !rows.every(isLegalDocument)) {
        setBackupMessage('ساختار فایل پشتیبان معتبر نیست؛ اطلاعات فعلی تغییر نکرد.')
        return
      }
      setDocuments(rows)
      setSelected(null)
      setActiveCategory('همه اسناد')
      setBackupMessage(`${rows.length.toLocaleString('fa-IR')} پرونده بازیابی شد.`)
    } catch {
      setBackupMessage('خواندن فایل ممکن نشد؛ فایل JSON را بررسی کنید.')
    } finally {
      event.target.value = ''
    }
  }

  function addDraft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!draftTitle.trim()) return
    const item: LegalDocument = {
      id: `draft-${Date.now()}`,
      title: draftTitle.trim(),
      category: draftCategory,
      type: 'پیش‌نویس ثبت‌شده',
      issuingAuthority: draftAuthority.trim() || 'تعیین نشده',
      number: 'ثبت نشده',
      issuedAt: 'ثبت نشده',
      effectiveStatus: 'در انتظار بررسی',
      sourceUrl: draftSource.trim(),
      officialText: 'متن رسمی هنوز وارد نشده است.',
      explanatoryText: 'توضیحات پس از بررسی سند تکمیل می‌شود.',
      analysis: 'این پیش‌نویس تا زمان بررسی منبع و اعتبار، قابل استناد حقوقی نیست.',
      tags: ['پیش‌نویس'],
      isSample: true,
    }
    setDocuments((current) => [item, ...current])
    setSelected(item)
    setShowAdd(false)
    setDraftTitle('')
    setDraftAuthority('')
    setDraftSource('')
    setActiveCategory('همه اسناد')
  }

  return (
    <div className="app-shell">
      <aside className={`sidebar ${mobileMenu ? 'sidebar-open' : ''}`}>
        <div className="brand">
          <div className="brand-mark"><Gavel size={24} /></div>
          <div><strong>بانک قوانین راهداری</strong><span>سامانه هوشمند حقوقی</span></div>
          <button className="icon-btn close-menu" onClick={() => setMobileMenu(false)} aria-label="بستن منو"><X /></button>
        </div>
        <div className="side-label">میز کار</div>
        <button className="nav-item active"><Activity size={18} /> نمای کلی</button>
        <button className="nav-item" onClick={() => { setActiveCategory('همه اسناد'); setSelected(null) }}><Archive size={18} /> بانک اسناد</button>
        <button className="nav-item" onClick={() => setShowAdd(true)}><FilePlus2 size={18} /> ثبت سند جدید</button>
        <div className="side-label category-label">موضوعات تخصصی</div>
        <div className="category-nav">
          {categories.slice(1).map((category) => (
            <button key={category} className={`nav-item ${activeCategory === category ? 'active-soft' : ''}`} onClick={() => { setActiveCategory(category); setSelected(null); setMobileMenu(false) }}>
              <span className="nav-dot" />{category}
            </button>
          ))}
        </div>
        <div className="sidebar-bottom">
          <div className="help-card"><CircleHelp size={19} /><div><b>راهنمای سامانه</b><span>آشنایی با ساختار بانک اسناد</span></div><ArrowUpLeft size={16} /></div>
          <div className="profile"><div className="avatar">م ف</div><div><b>مدیریت سامانه</b><span>نسخه توسعه ۰.۱</span></div><ChevronDown size={16} /></div>
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <button className="icon-btn menu-trigger" onClick={() => setMobileMenu(true)} aria-label="باز کردن منو"><Menu /></button>
          <div className="breadcrumb">سامانه‌ها <span>/</span> <b>بانک جامع قوانین راهداری</b></div>
          <div className="top-actions"><span className={`connection-label connection-${backendState}`}>{backendState === 'connected' ? 'پایگاه داده متصل' : backendState === 'connecting' ? 'در حال اتصال' : backendState === 'unavailable' ? 'عدم دسترسی به سرور' : 'حالت محلی'}</span><span className="secure-label"><ShieldCheck size={15} /> محیط مستقل</span><div className="top-avatar">م</div></div>
        </header>

        <div className="page-content">
          <section className="welcome-row">
            <div><div className="eyebrow"><span className="live-dot" /> پایگاه دانش حقوقی و فنی</div><h1>بانک جامع هوشمند قوانین راهداری ایران</h1><p>مرجع یکپارچه جست‌وجو، بررسی و تحلیل مستند مقررات حوزه راه و حمل‌ونقل جاده‌ای</p></div>
            <button className="primary-btn" onClick={() => setShowAdd(true)}><FilePlus2 size={18} /> ثبت پرونده سند</button>
          </section>

          <section className="stats-grid">
            {dashboardStats.map(({ label, value, icon: Icon, note }, index) => <div className="stat-card" key={label}><div className={`stat-icon stat-${index}`}><Icon size={20} /></div><div className="stat-copy"><span>{label}</span><strong>{value.toLocaleString('fa-IR')}</strong></div><span className="stat-note">{note}</span></div>)}</section>

          <section className="assistant-banner">
            <div className="assistant-icon"><Bot size={25} /></div>
            <div className="assistant-copy"><div><span className="ai-chip"><Sparkles size={13} /> دستیار حقوقی هوشمند</span><span className="soon-chip">آماده اتصال</span></div><h2>پاسخ مستند، بر پایه متن و ماده قانونی</h2><p>زیرساخت جایگاه دستیار آماده شده است؛ اتصال هوش مصنوعی پس از راه‌اندازی backend امن و نمایه‌سازی اسناد رسمی فعال می‌شود.</p></div>
            <button className="assistant-btn" disabled><Bot size={17} /> به‌زودی فعال می‌شود</button>
          </section>

          <section className="documents-section">
            <div className="section-heading"><div><h2>بانک اسناد و مقررات</h2><p>جست‌وجو و مرور پرونده‌های حقوقی و فنی</p></div><span className="result-count">{filtered.length.toLocaleString('fa-IR')} پرونده</span></div>
            <div className="toolbar">
              <div className="search-box"><Search size={19} /><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="جست‌وجو در عنوان، شماره، مرجع یا کلیدواژه..." /><kbd>⌕</kbd></div>
              <button className="filter-btn" onClick={() => setActiveCategory('همه اسناد')}><Filter size={17} /> همه دسته‌ها <ChevronDown size={15} /></button>
              <button className="filter-btn backup-btn" onClick={exportBackup}><Download size={16} /> پشتیبان‌گیری</button>
              <button className="filter-btn backup-btn" onClick={() => backupInput.current?.click()}><Upload size={16} /> بازیابی</button>
              <input ref={backupInput} type="file" accept="application/json,.json" hidden onChange={importBackup} />
            </div>
            {backupMessage && <div className="backup-message" role="status">{backupMessage}<button onClick={() => setBackupMessage('')} aria-label="بستن پیام"><X size={13} /></button></div>}
            <div className="category-pills">
              {categories.map((category) => <button key={category} onClick={() => { setActiveCategory(category); setSelected(null) }} className={activeCategory === category ? 'pill selected' : 'pill'}>{category}</button>)}
            </div>
            <div className="document-list">
              {filtered.map((doc) => <button className={`document-card ${selected?.id === doc.id ? 'document-selected' : ''}`} key={doc.id} onClick={() => setSelected(doc)}>
                <div className="doc-icon"><FileText size={21} /></div><div className="doc-main"><div className="doc-meta"><span>{doc.category}</span><i /> <span>{doc.type}</span></div><h3>{doc.title}</h3><div className="doc-sub"><span>مرجع: {doc.issuingAuthority}</span><span>شناسه: {doc.number}</span></div></div><div className="doc-status"><span className="status-pending">{doc.effectiveStatus}</span><small>{doc.isSample ? 'نمونه / غیررسمی' : 'پیش‌نویس'}</small></div><ArrowUpLeft className="doc-arrow" size={18} /></button>)}
              {filtered.length === 0 && <div className="empty-state"><Search size={28} /><b>موردی پیدا نشد</b><span>عبارت جست‌وجو یا دسته‌بندی را تغییر دهید.</span></div>}
            </div>
          </section>

          {selected && <section className="detail-panel">
            <div className="detail-header"><div><span className="detail-kicker">نمای پرونده سند</span><h2>{selected.title}</h2></div><button className="icon-btn" onClick={() => setSelected(null)} aria-label="بستن جزئیات"><X /></button></div>
            <div className="detail-grid"><div><span>دسته‌بندی</span><b>{selected.category}</b></div><div><span>مرجع صادرکننده</span><b>{selected.issuingAuthority}</b></div><div><span>شماره / شناسه</span><b>{selected.number}</b></div><div><span>وضعیت اعتبار</span><b>{selected.effectiveStatus}</b></div></div>
            <div className="legal-block"><h3><FileText size={17} /> متن رسمی سند</h3><p>{selected.officialText}</p></div>
            <div className="explain-grid"><div><h3>توضیح ساده</h3><p>{selected.explanatoryText}</p></div><div><h3>یادداشت تحلیلی</h3><p>{selected.analysis}</p></div></div>
            <div className="source-row"><span>منبع رسمی:</span>{selected.sourceUrl ? <a href={selected.sourceUrl} target="_blank" rel="noreferrer">{selected.sourceUrl}</a> : <b>ثبت نشده</b>}<span className="sample-warning">این پرونده برای نمایش ساختار است و استناد حقوقی ندارد.</span></div>
          </section>}

          <footer className="footer"><span>بانک جامع هوشمند قوانین راهداری ایران</span><span>طراحی محصول: مهدی فتاحی · نسخه توسعه ۰.۱</span></footer>
        </div>
      </main>

      {showAdd && <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) setShowAdd(false) }}><form className="modal" onSubmit={addDraft}>
        <div className="modal-heading"><div><span>مدیریت بانک اسناد</span><h2>ثبت پرونده جدید</h2></div><button type="button" className="icon-btn" onClick={() => setShowAdd(false)} aria-label="بستن"><X /></button></div>
        <div className="notice"><CheckCircle2 size={17} /> ثبت در این نسخه فقط محلی و موقت است و به پایگاه دائمی ارسال نمی‌شود.</div>
        <label>عنوان سند<input required value={draftTitle} onChange={(e) => setDraftTitle(e.target.value)} placeholder="عنوان کامل سند را وارد کنید" /></label>
        <label>دسته‌بندی<select value={draftCategory} onChange={(e) => setDraftCategory(e.target.value)}>{categories.slice(1).map((item) => <option key={item}>{item}</option>)}</select></label>
        <label>مرجع صادرکننده<input value={draftAuthority} onChange={(e) => setDraftAuthority(e.target.value)} placeholder="مثلاً مرجع تصویب یا ابلاغ" /></label>
        <label>نشانی منبع رسمی<input type="url" value={draftSource} onChange={(e) => setDraftSource(e.target.value)} placeholder="https://" /></label>
        <div className="modal-actions"><button type="button" className="secondary-btn" onClick={() => setShowAdd(false)}>انصراف</button><button type="submit" className="primary-btn">ثبت پیش‌نویس</button></div>
      </form></div>}
    </div>
  )
}

export default App
