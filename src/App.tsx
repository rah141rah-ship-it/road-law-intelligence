import { useEffect, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import {
  Activity, Archive, ArrowUpLeft, BookOpen, Bot, ChevronDown,
  CircleHelp, FilePlus2, FileText, Filter, Gavel, Menu, Search, ShieldCheck,
  Sparkles, X,
} from 'lucide-react'
import { categories } from './data/categories'
import type { LegalDocument } from './types/document'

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
  const [documents, setDocuments] = useState<LegalDocument[]>([])
  const [query, setQuery] = useState('')
  const [activeCategory, setActiveCategory] = useState<string>('همه اسناد')
  const [selected, setSelected] = useState<LegalDocument | null>(null)
  const [showAdd, setShowAdd] = useState(false)
  const [mobileMenu, setMobileMenu] = useState(false)
  const [apiToken, setApiToken] = useState('')
  const [tokenDraft, setTokenDraft] = useState('')
  const [authenticatedRole, setAuthenticatedRole] = useState<'admin' | 'editor' | 'reviewer' | null>(null)
  const [loginOpen, setLoginOpen] = useState(false)
  const [loginMessage, setLoginMessage] = useState('')
  const [formMessage, setFormMessage] = useState('')
  const [draftTitle, setDraftTitle] = useState('')
  const [draftCategory, setDraftCategory] = useState('قوانین و مقررات بالادستی')
  const [draftAuthority, setDraftAuthority] = useState('')
  const [draftType, setDraftType] = useState('قانون / مقرره')
  const [draftNumber, setDraftNumber] = useState('')
  const [draftIssuedAt, setDraftIssuedAt] = useState('')
  const [draftOfficialText, setDraftOfficialText] = useState('')
  const [draftSource, setDraftSource] = useState('')
  const [draftSourceName, setDraftSourceName] = useState('')
  const [draftSourceVerifiedAt, setDraftSourceVerifiedAt] = useState('')
  const [draftExplanation, setDraftExplanation] = useState('')
  const [draftAnalysis, setDraftAnalysis] = useState('')
  const [backendState, setBackendState] = useState<'connecting' | 'connected' | 'unavailable'>('connecting')

  useEffect(() => {
    const apiBaseUrl = import.meta.env.VITE_API_BASE_URL || ''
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
        setDocuments([])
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

  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setLoginMessage('در حال بررسی دسترسی...')
    try {
      const response = await fetch(`${import.meta.env.VITE_API_BASE_URL || ''}/api/v1/session`, {
        headers: { Authorization: `Bearer ${tokenDraft.trim()}`, Accept: 'application/json' },
      })
      if (!response.ok) throw new Error('توکن معتبر نیست یا دسترسی فعال نشده است.')
      const payload = await response.json() as { role?: 'admin' | 'editor' | 'reviewer' }
      if (!payload.role) throw new Error('پاسخ سرور معتبر نیست.')
      setApiToken(tokenDraft.trim())
      setAuthenticatedRole(payload.role)
      setTokenDraft('')
      setLoginMessage('')
      setFormMessage('')
      setLoginOpen(false)
    } catch (error) {
      setLoginMessage(error instanceof Error ? error.message : 'ارتباط با سرور برقرار نشد.')
    }
  }

  function logout() {
    setApiToken('')
    setAuthenticatedRole(null)
    setLoginMessage('')
  }

  async function reviewSelected() {
    if (!selected || !apiToken || !authenticatedRole || !['admin', 'reviewer'].includes(authenticatedRole)) return
    try {
      const response = await fetch(`${import.meta.env.VITE_API_BASE_URL || ''}/api/v1/documents/${encodeURIComponent(selected.id)}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiToken}`, Accept: 'application/json' },
        body: JSON.stringify({ status: 'معتبر', note: 'تأیید پس از بررسی کارشناس' }),
      })
      if (!response.ok) throw new Error(response.status === 409 ? 'این پرونده هنوز شرایط فنی تأیید را ندارد.' : 'تغییر وضعیت در سرور انجام نشد.')
      const updated = await response.json() as LegalDocument
      setDocuments(current => current.map(doc => doc.id === updated.id ? updated : doc))
      setSelected(updated)
      setFormMessage('')
    } catch (error) {
      setFormMessage(error instanceof Error ? error.message : 'خطا در ثبت تصمیم بازبینی.')
    }
  }

  async function addDraft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!draftTitle.trim()) return
    if (!apiToken || !authenticatedRole || !['admin', 'editor'].includes(authenticatedRole)) {
      setFormMessage('برای ثبت سند، ابتدا با دسترسی مدیر یا کارشناس وارد شوید.')
      setLoginOpen(true)
      return
    }
    const item: LegalDocument = {
      id: `draft-${Date.now()}`,
      title: draftTitle.trim(),
      category: draftCategory,
      type: draftType.trim() || 'سند حقوقی',
      issuingAuthority: draftAuthority.trim() || 'تعیین نشده',
      number: draftNumber.trim() || `ثبت-${Date.now()}`,
      issuedAt: draftIssuedAt.trim() || 'تعیین نشده',
      effectiveStatus: 'در انتظار بررسی',
      sourceUrl: draftSource.trim(),
      officialText: draftOfficialText.trim() || 'متن رسمی هنوز وارد نشده است.',
      explanatoryText: draftExplanation.trim(),
      analysis: draftAnalysis.trim(),
      tags: ['پیش‌نویس'],
      isSample: !(draftSource.trim() && draftSourceName.trim() && draftSourceVerifiedAt.trim() && draftOfficialText.trim()),
      sourceName: draftSourceName.trim() || undefined,
      sourceVerifiedAt: draftSourceVerifiedAt.trim() || undefined,
    }
    try {
      const response = await fetch(`${import.meta.env.VITE_API_BASE_URL || ''}/api/v1/documents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiToken}`, Accept: 'application/json' },
        body: JSON.stringify(item),
      })
      if (response.status === 401 || response.status === 403) {
        setFormMessage('دسترسی ثبت سند تأیید نشد؛ دوباره وارد شوید.')
        setLoginOpen(true)
        return
      }
      if (!response.ok) throw new Error(response.status === 409 ? 'شناسه این سند قبلاً ثبت شده است.' : 'ثبت سند در پایگاه مرکزی انجام نشد.')
      const saved = await response.json() as LegalDocument
      setDocuments((current) => [saved, ...current.filter(doc => doc.id !== saved.id)])
      setSelected(saved)
      setShowAdd(false)
      setDraftTitle('')
      setDraftAuthority('')
      setDraftType('قانون / مقرره')
      setDraftNumber('')
      setDraftIssuedAt('')
      setDraftOfficialText('')
      setDraftSource('')
      setDraftSourceName('')
      setDraftSourceVerifiedAt('')
      setDraftExplanation('')
      setDraftAnalysis('')
      setFormMessage('')
      setActiveCategory('همه اسناد')
    } catch (error) {
      setFormMessage(error instanceof Error ? error.message : 'خطا در ارتباط با پایگاه داده.')
    }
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
          <div className="top-actions"><span className={`connection-label connection-${backendState}`}>{backendState === 'connected' ? 'پایگاه داده متصل' : backendState === 'connecting' ? 'در حال اتصال' : 'عدم دسترسی به سرور'}</span>{authenticatedRole ? <button className="filter-btn" onClick={logout}>خروج ({authenticatedRole === 'admin' ? 'مدیر' : authenticatedRole === 'editor' ? 'کارشناس' : 'بازبین'})</button> : <button className="filter-btn" onClick={() => setLoginOpen(true)}>ورود کارشناسان</button>}<span className="secure-label"><ShieldCheck size={15} /> آنلاین</span><div className="top-avatar">م</div></div>
        </header>

        <div className="page-content">
          <section className="welcome-row">
            <div><div className="eyebrow"><span className="live-dot" /> پایگاه دانش حقوقی و فنی</div><h1>بانک جامع هوشمند قوانین راهداری ایران</h1><p>مرجع یکپارچه جست‌وجو، بررسی و تحلیل مستند مقررات حوزه راه و حمل‌ونقل جاده‌ای</p></div>
            <button className="primary-btn" onClick={() => setShowAdd(true)}><FilePlus2 size={18} /> ثبت پرونده سند</button>
          </section>

          <section className="stats-grid">
            {dashboardStats.map(({ label, value, icon: Icon, note }, index) => <div className="stat-card" key={label}><div className={`stat-icon stat-${index}`}><Icon size={20} /></div><div className="stat-copy"><span>{label}</span><strong>{value.toLocaleString('fa-IR')}</strong></div><span className="stat-note">{note}</span></div>)}</section>

          {backendState === 'unavailable' && <div className="backup-message" role="alert">اتصال به پایگاه مرکزی برقرار نیست؛ برای جلوگیری از ثبت ناقص، اطلاعات در مرورگر ذخیره نمی‌شود.</div>}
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
            </div>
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
            {formMessage && <div className="backup-message" role="status">{formMessage}</div>}
            <div className="detail-header"><div><span className="detail-kicker">نمای پرونده سند</span><h2>{selected.title}</h2></div><div className="detail-actions">{authenticatedRole && ['admin', 'reviewer'].includes(authenticatedRole) && selected.effectiveStatus !== 'معتبر' && !selected.isSample && selected.sourceUrl && selected.sourceName && selected.sourceVerifiedAt && <button className="primary-btn" onClick={reviewSelected}>تأیید پس از بررسی</button>}<button className="icon-btn" onClick={() => setSelected(null)} aria-label="بستن جزئیات"><X /></button></div></div>
            <div className="detail-grid"><div><span>دسته‌بندی</span><b>{selected.category}</b></div><div><span>مرجع صادرکننده</span><b>{selected.issuingAuthority}</b></div><div><span>شماره / شناسه</span><b>{selected.number}</b></div><div><span>وضعیت اعتبار</span><b>{selected.effectiveStatus}</b></div></div>
            <div className="legal-block"><h3><FileText size={17} /> متن رسمی سند</h3><p>{selected.officialText}</p></div>
            <div className="explain-grid"><div><h3>توضیح ساده</h3><p>{selected.explanatoryText}</p></div><div><h3>یادداشت تحلیلی</h3><p>{selected.analysis}</p></div></div>
            <div className="source-row"><span>منبع رسمی:</span>{selected.sourceUrl ? <a href={selected.sourceUrl} target="_blank" rel="noreferrer">{selected.sourceUrl}</a> : <b>ثبت نشده</b>}<span className="sample-warning">این پرونده برای نمایش ساختار است و استناد حقوقی ندارد.</span></div>
          </section>}

          <footer className="footer"><span>بانک جامع هوشمند قوانین راهداری ایران</span><span>طراحی محصول: مهدی فتاحی · نسخه توسعه ۰.۱</span></footer>
        </div>
      </main>

      {loginOpen && <div className="modal-backdrop login-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) setLoginOpen(false) }}><form className="modal" onSubmit={login}>
        <div className="modal-heading"><div><span>دسترسی امن سامانه</span><h2>ورود مدیر و کارشناسان</h2></div><button type="button" className="icon-btn" onClick={() => setLoginOpen(false)} aria-label="بستن"><X /></button></div>
        <p className="notice">توکن دسترسی را فقط از مدیر سامانه دریافت کنید. توکن در حافظه همین صفحه نگهداری می‌شود و پس از خروج پاک خواهد شد.</p>
        <label>توکن دسترسی<input required type="password" autoComplete="off" value={tokenDraft} onChange={(e) => setTokenDraft(e.target.value)} placeholder="توکن محرمانه سامانه" /></label>
        {loginMessage && <div className="backup-message" role="status">{loginMessage}</div>}
        <div className="modal-actions"><button type="button" className="secondary-btn" onClick={() => setLoginOpen(false)}>انصراف</button><button type="submit" className="primary-btn">بررسی و ورود</button></div>
      </form></div>}

      {showAdd && <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) setShowAdd(false) }}><form className="modal" onSubmit={addDraft}>
        <div className="modal-heading"><div><span>مدیریت بانک اسناد</span><h2>ثبت پرونده جدید</h2></div><button type="button" className="icon-btn" onClick={() => setShowAdd(false)} aria-label="بستن"><X /></button></div>
        <div className="notice"><ShieldCheck size={17} /> پیش‌نویس مستقیماً به پایگاه مرکزی ارسال می‌شود و رویداد ثبت آن در سوابق ممیزی ذخیره خواهد شد.</div>{formMessage && <div className="backup-message" role="alert">{formMessage}</div>}
        <label>عنوان سند<input required value={draftTitle} onChange={(e) => setDraftTitle(e.target.value)} placeholder="عنوان کامل سند را وارد کنید" /></label>
        <label>دسته‌بندی<select value={draftCategory} onChange={(e) => setDraftCategory(e.target.value)}>{categories.slice(1).map((item) => <option key={item}>{item}</option>)}</select></label>
        <label>نوع سند<input value={draftType} onChange={(e) => setDraftType(e.target.value)} placeholder="قانون، آیین‌نامه، تصویب‌نامه، بخشنامه..." /></label>
        <label>مرجع صادرکننده<input value={draftAuthority} onChange={(e) => setDraftAuthority(e.target.value)} placeholder="مرجع تصویب یا ابلاغ" /></label>
        <label>شماره سند<input value={draftNumber} onChange={(e) => setDraftNumber(e.target.value)} placeholder="شماره و شناسه رسمی" /></label>
        <label>تاریخ تصویب یا صدور<input value={draftIssuedAt} onChange={(e) => setDraftIssuedAt(e.target.value)} placeholder="مثلاً ۱۴۰۲/۰۵/۱۲" /></label>
        <label>متن رسمی سند<textarea rows={5} value={draftOfficialText} onChange={(e) => setDraftOfficialText(e.target.value)} placeholder="متن را عیناً از منبع رسمی وارد کنید" /></label>
        <label>نشانی منبع رسمی<input type="url" value={draftSource} onChange={(e) => setDraftSource(e.target.value)} placeholder="https://" /></label>
        <label>نام منبع<input value={draftSourceName} onChange={(e) => setDraftSourceName(e.target.value)} placeholder="مثلاً روزنامه رسمی یا سامانه قوانین" /></label>
        <label>تاریخ راستی‌آزمایی منبع<input type="date" value={draftSourceVerifiedAt} onChange={(e) => setDraftSourceVerifiedAt(e.target.value)} /></label>
        <label>توضیح ساده<textarea rows={3} value={draftExplanation} onChange={(e) => setDraftExplanation(e.target.value)} placeholder="توضیح غیررسمی برای فهم بهتر سند" /></label>
        <label>یادداشت تحلیلی<textarea rows={3} value={draftAnalysis} onChange={(e) => setDraftAnalysis(e.target.value)} placeholder="یادداشت کارشناسی؛ جدا از متن رسمی" /></label>
        <div className="modal-actions"><button type="button" className="secondary-btn" onClick={() => setShowAdd(false)}>انصراف</button><button type="submit" className="primary-btn">ثبت پیش‌نویس</button></div>
      </form></div>}
    </div>
  )
}

export default App
