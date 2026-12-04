CREATE TABLE IF NOT EXISTS legal_documents (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  document_type TEXT NOT NULL,
  issuing_authority TEXT NOT NULL,
  document_number TEXT NOT NULL,
  issued_at TEXT NOT NULL,
  effective_status TEXT NOT NULL CHECK (effective_status IN ('در انتظار بررسی','معتبر','اصلاح‌شده','منسوخ','نامشخص')),
  source_url TEXT NOT NULL DEFAULT '',
  official_text TEXT NOT NULL DEFAULT '',
  explanatory_text TEXT NOT NULL DEFAULT '',
  analysis TEXT NOT NULL DEFAULT '',
  tags_json TEXT NOT NULL DEFAULT '[]',
  is_sample INTEGER NOT NULL DEFAULT 1,
  publication_date TEXT,
  publication_reference TEXT,
  effective_from TEXT,
  effective_to TEXT,
  source_name TEXT,
  source_verified_at TEXT,
  provisions_json TEXT NOT NULL DEFAULT '[]',
  relations_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS legal_documents_category_idx ON legal_documents(category);
CREATE INDEX IF NOT EXISTS legal_documents_status_idx ON legal_documents(effective_status);
CREATE INDEX IF NOT EXISTS legal_documents_updated_idx ON legal_documents(updated_at DESC);
CREATE INDEX IF NOT EXISTS legal_documents_title_idx ON legal_documents(title);
CREATE TABLE IF NOT EXISTS audit_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_role TEXT NOT NULL CHECK (actor_role IN ('admin','editor','reviewer','system')),
  action TEXT NOT NULL,
  document_id TEXT,
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(document_id) REFERENCES legal_documents(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS audit_events_created_idx ON audit_events(created_at DESC);

INSERT OR IGNORE INTO legal_documents
(id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags_json,is_sample)
VALUES
('sample-001','نمونه ساختار پرونده ضوابط ایمنی راه','ایمنی و ترافیک','نمونه نمایشی','مرجع صادرکننده نمونه','نمونه-۰۰۱','—','در انتظار بررسی','','متن رسمی در این پیش‌نمایش درج نشده است. پس از ورود سند معتبر، متن عیناً در این قسمت ثبت خواهد شد.','این بخش برای توضیح ساده مفاد سند در نظر گرفته شده است.','تحلیل حقوقی فقط پس از ثبت منبع رسمی، تاریخ اعتبار و متن کامل سند ارائه می‌شود.','["ایمنی","راه","نمونه"]',1),
('sample-002','نمونه پرونده حریم قانونی راه','حریم و حقوق راه','نمونه نمایشی','مرجع صادرکننده نمونه','نمونه-۰۰۲','—','نامشخص','','این رکورد صرفاً برای نمایش تفکیک متن رسمی از محتوای تحلیلی ساخته شده است.','در این قسمت مفهوم سند با زبان ساده توضیح داده می‌شود.','برای استناد حقوقی باید متن رسمی و آخرین اصلاحات بررسی شود.','["حریم","حقوق راه","نمونه"]',1),
('sample-003','نمونه دستورالعمل نگهداری و بهره‌برداری','بخشنامه‌ها و دستورالعمل‌ها','نمونه نمایشی','مرجع صادرکننده نمونه','نمونه-۰۰۳','—','در انتظار بررسی','','هنوز هیچ متن رسمی به این پرونده پیوست نشده است.','شرح کاربردی سند پس از بررسی کارشناسی تکمیل خواهد شد.','سامانه باید ارتباط این سند با قوانین بالادستی و اسناد اصلاحی را نمایش دهد.','["نگهداری","بهره‌برداری","نمونه"]',1);
