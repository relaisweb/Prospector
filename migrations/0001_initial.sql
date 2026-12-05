-- Relais Web Prospecteur — schéma initial (D1 / SQLite).
-- Conventions : IDs texte (ULID), dates UTC ISO 8601 (TEXT), montants entiers en cents CAD,
-- coûts API en micro-CAD. NULL = inconnu (distinct de 0/faux).

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  access_subject TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('ADMIN', 'SALES')),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE sources (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('OPEN_DATA', 'MANUAL', 'SEARCH_API', 'AUDIT', 'DEMO', 'INBOUND')),
  terms_url TEXT,
  permitted_use TEXT NOT NULL,
  -- Champs autorisés à l'export (JSON array) ; [] = rien d'exportable depuis cette source.
  exportable_fields_json TEXT NOT NULL DEFAULT '[]',
  retention_days INTEGER,
  approval_status TEXT NOT NULL CHECK (approval_status IN ('PENDING', 'APPROVED', 'REJECTED')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE companies (
  id TEXT PRIMARY KEY,
  legal_name TEXT NOT NULL,
  trade_name TEXT,
  search_name TEXT NOT NULL,
  -- Clé de comparaison de raison sociale (sans suffixes juridiques), pour détecter les homonymes.
  name_key TEXT NOT NULL DEFAULT '',
  municipality TEXT,
  municipality_search TEXT,
  region TEXT,
  postal_prefix TEXT,
  origin TEXT NOT NULL CHECK (origin IN ('IMPORT', 'MANUAL', 'DEMO')),
  is_demo INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
  source_status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (source_status IN ('ACTIVE', 'TO_VERIFY', 'MANUAL')),
  source_date TEXT,
  primary_trade TEXT,
  web_status TEXT NOT NULL DEFAULT 'UNCHECKED' CHECK (web_status IN (
    'UNCHECKED', 'SEARCHING', 'OFFICIAL_SITE_FOUND', 'SOCIAL_ONLY', 'NO_SITE_FOUND',
    'SITE_UNREACHABLE', 'AMBIGUOUS', 'ERROR')),
  web_status_validated INTEGER NOT NULL DEFAULT 0 CHECK (web_status_validated IN (0, 1)),
  web_confidence TEXT CHECK (web_confidence IN ('LOW', 'MEDIUM', 'HIGH')),
  web_confidence_reason TEXT,
  web_checked_at TEXT,
  searches_done INTEGER NOT NULL DEFAULT 0,
  verified_at TEXT,
  verified_by TEXT REFERENCES users(id),
  review_required INTEGER NOT NULL DEFAULT 0 CHECK (review_required IN (0, 1)),
  license_doubtful INTEGER NOT NULL DEFAULT 0 CHECK (license_doubtful IN (0, 1)),
  residential_confirmed INTEGER CHECK (residential_confirmed IN (0, 1)),
  recent_project_confirmed INTEGER CHECK (recent_project_confirmed IN (0, 1)),
  recent_activity_confirmed INTEGER CHECK (recent_activity_confirmed IN (0, 1)),
  major_defect_confirmed INTEGER CHECK (major_defect_confirmed IN (0, 1)),
  manual_score_note TEXT,
  score_current INTEGER,
  score_version INTEGER,
  score_provisional INTEGER NOT NULL DEFAULT 1 CHECK (score_provisional IN (0, 1)),
  priority TEXT CHECK (priority IN ('A', 'B', 'C', 'D')),
  evidence_coverage INTEGER,
  match_score INTEGER,
  notes TEXT,
  deleted_at TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_companies_search_name ON companies(search_name);
CREATE INDEX idx_companies_name_key ON companies(name_key);
CREATE INDEX idx_companies_municipality ON companies(municipality_search);
CREATE INDEX idx_companies_web_status ON companies(web_status);
CREATE INDEX idx_companies_score ON companies(score_current DESC, id);
CREATE INDEX idx_companies_created ON companies(created_at DESC, id);
CREATE INDEX idx_companies_region ON companies(region);
CREATE INDEX idx_companies_trade ON companies(primary_trade);

CREATE TABLE external_ids (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('NEQ', 'RBQ')),
  value_normalized TEXT NOT NULL,
  value_source TEXT,
  source_id TEXT REFERENCES sources(id),
  created_at TEXT NOT NULL,
  UNIQUE (kind, value_normalized)
);
CREATE INDEX idx_external_ids_company ON external_ids(company_id);

CREATE TABLE imports (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL REFERENCES sources(id),
  file_name TEXT,
  checksum TEXT NOT NULL,
  snapshot_type TEXT NOT NULL CHECK (snapshot_type IN ('FULL', 'PARTIAL')),
  source_license TEXT,
  source_date TEXT,
  status TEXT NOT NULL CHECK (status IN ('CREATED', 'RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED')),
  is_demo INTEGER NOT NULL DEFAULT 0,
  mapping_json TEXT NOT NULL,
  expected_rows INTEGER,
  expected_batches INTEGER,
  counters_json TEXT NOT NULL DEFAULT '{}',
  checkpoint INTEGER NOT NULL DEFAULT -1,
  idempotency_key TEXT UNIQUE,
  created_by TEXT REFERENCES users(id),
  started_at TEXT NOT NULL,
  finished_at TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_imports_started ON imports(started_at DESC);

CREATE TABLE import_batches (
  import_id TEXT NOT NULL REFERENCES imports(id) ON DELETE CASCADE,
  batch_no INTEGER NOT NULL,
  checksum TEXT NOT NULL,
  row_count INTEGER NOT NULL,
  result_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (import_id, batch_no)
);

CREATE TABLE import_errors (
  id TEXT PRIMARY KEY,
  import_id TEXT NOT NULL REFERENCES imports(id) ON DELETE CASCADE,
  row_number INTEGER NOT NULL,
  error_code TEXT NOT NULL,
  sanitized_detail TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_import_errors_import ON import_errors(import_id, row_number);

CREATE TABLE licenses (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  rbq_number TEXT NOT NULL UNIQUE,
  rbq_number_source TEXT,
  source_status TEXT NOT NULL CHECK (source_status IN ('ACTIVE', 'TO_VERIFY', 'MANUAL')),
  source_label TEXT,
  last_seen_at TEXT,
  last_import_id TEXT REFERENCES imports(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_licenses_company ON licenses(company_id);
CREATE INDEX idx_licenses_last_import ON licenses(last_import_id);

CREATE TABLE license_categories (
  license_id TEXT NOT NULL REFERENCES licenses(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  label TEXT,
  PRIMARY KEY (license_id, code)
);
CREATE INDEX idx_license_categories_code ON license_categories(code);

-- Éléments de revue humaine (conflits d'identifiants, homonymes, correspondances incertaines).
CREATE TABLE review_items (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('ID_CONFLICT', 'HOMONYM', 'DOMAIN_MATCH', 'LICENSE_TO_VERIFY', 'MANUAL_DUPLICATE')),
  company_id TEXT REFERENCES companies(id) ON DELETE CASCADE,
  related_company_id TEXT REFERENCES companies(id) ON DELETE SET NULL,
  import_id TEXT REFERENCES imports(id) ON DELETE SET NULL,
  detail_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'RESOLVED', 'DISMISSED')),
  resolution_note TEXT,
  resolved_by TEXT REFERENCES users(id),
  resolved_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_review_items_status ON review_items(status, created_at);
CREATE INDEX idx_review_items_company ON review_items(company_id);

CREATE TABLE observations (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  source_id TEXT REFERENCES sources(id),
  audit_id TEXT,
  type TEXT NOT NULL,
  value_json TEXT NOT NULL,
  result TEXT CHECK (result IN ('PASS', 'FAIL', 'UNKNOWN', 'NOT_APPLICABLE')),
  reason TEXT,
  evidence_url TEXT,
  method TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  confidence TEXT NOT NULL CHECK (confidence IN ('LOW', 'MEDIUM', 'HIGH')),
  verification_status TEXT NOT NULL DEFAULT 'UNVERIFIED' CHECK (verification_status IN ('UNVERIFIED', 'VERIFIED', 'REJECTED')),
  verified_by TEXT REFERENCES users(id),
  verified_at TEXT,
  expires_at TEXT,
  superseded_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_observations_company ON observations(company_id, type, observed_at DESC);
CREATE INDEX idx_observations_audit ON observations(audit_id);

CREATE TABLE domains (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  normalized_url TEXT NOT NULL,
  hostname TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'WEBSITE' CHECK (kind IN ('WEBSITE', 'SOCIAL')),
  match_score INTEGER,
  match_breakdown_json TEXT,
  status TEXT NOT NULL CHECK (status IN ('CANDIDATE', 'TO_REVIEW', 'VALIDATED', 'REJECTED', 'UNREACHABLE')),
  evidence_note TEXT,
  evidence_url TEXT,
  proposed_by TEXT,
  verified_by TEXT REFERENCES users(id),
  verified_at TEXT,
  last_checked_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (company_id, hostname)
);
CREATE INDEX idx_domains_company ON domains(company_id);

CREATE TABLE contacts (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('PHONE', 'EMAIL', 'FORM')),
  value_normalized TEXT NOT NULL,
  label TEXT,
  business_verified INTEGER NOT NULL DEFAULT 0 CHECK (business_verified IN (0, 1)),
  source_observation_id TEXT REFERENCES observations(id) ON DELETE SET NULL,
  evidence_url TEXT,
  verified_at TEXT,
  verified_by TEXT REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INVALID', 'REMOVED')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (company_id, type, value_normalized)
);
CREATE INDEX idx_contacts_company ON contacts(company_id);

CREATE TABLE audits (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  domain_id TEXT REFERENCES domains(id) ON DELETE SET NULL,
  method TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('RUNNING', 'COMPLETED', 'PARTIAL', 'BLOCKED', 'FAILED')),
  started_at TEXT NOT NULL,
  ended_at TEXT,
  result_json TEXT,
  version INTEGER NOT NULL,
  is_fixture INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT
);
CREATE INDEX idx_audits_company ON audits(company_id, started_at DESC);

CREATE TABLE score_history (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  rules_version INTEGER NOT NULL,
  score INTEGER NOT NULL,
  provisional INTEGER NOT NULL,
  breakdown_json TEXT NOT NULL,
  evidence_coverage INTEGER NOT NULL,
  calculated_at TEXT NOT NULL,
  calculated_by TEXT
);
CREATE INDEX idx_score_history_company ON score_history(company_id, calculated_at DESC);

CREATE TABLE offers (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  one_time_cents INTEGER NOT NULL CHECK (one_time_cents >= 0),
  setup_fee_cents INTEGER CHECK (setup_fee_cents >= 0),
  monthly_cents INTEGER NOT NULL CHECK (monthly_cents >= 0),
  currency TEXT NOT NULL DEFAULT 'CAD',
  taxes_included INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE opportunities (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  stage TEXT NOT NULL CHECK (stage IN ('NEW', 'TO_REVIEW', 'READY', 'CONTACTED', 'INTERESTED', 'DEMO_PLANNED',
    'DEMO_PRESENTED', 'QUOTE_SENT', 'WON', 'LOST', 'ON_HOLD')),
  is_open INTEGER GENERATED ALWAYS AS (CASE WHEN stage IN ('WON', 'LOST') THEN 0 ELSE 1 END) STORED,
  loss_reason TEXT,
  assigned_user_id TEXT REFERENCES users(id),
  offer_snapshot_json TEXT,
  one_time_cents INTEGER CHECK (one_time_cents >= 0),
  monthly_cents INTEGER CHECK (monthly_cents >= 0),
  payment_mode TEXT,
  signed_at TEXT,
  subscription_start TEXT,
  subscription_end TEXT,
  first_contacted_at TEXT,
  first_response_at TEXT,
  demo_url TEXT,
  brief TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
-- Une seule opportunité ouverte par entreprise (contrainte DB, pas seulement UI).
CREATE UNIQUE INDEX uq_opportunities_open_company ON opportunities(company_id) WHERE stage NOT IN ('WON', 'LOST');
CREATE INDEX idx_opportunities_stage ON opportunities(stage, updated_at DESC);
CREATE INDEX idx_opportunities_company ON opportunities(company_id);
CREATE INDEX idx_opportunities_signed ON opportunities(signed_at);

CREATE TABLE opportunity_events (
  id TEXT PRIMARY KEY,
  opportunity_id TEXT NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
  actor_id TEXT REFERENCES users(id),
  from_stage TEXT,
  to_stage TEXT NOT NULL,
  note TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_opportunity_events_opp ON opportunity_events(opportunity_id, created_at);
CREATE INDEX idx_opportunity_events_stage ON opportunity_events(to_stage, created_at);

CREATE TABLE activities (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  opportunity_id TEXT REFERENCES opportunities(id) ON DELETE SET NULL,
  actor_id TEXT REFERENCES users(id),
  type TEXT NOT NULL CHECK (type IN ('CALL', 'MEETING', 'EMAIL_MANUAL', 'NOTE', 'DEMO', 'PROPOSAL', 'STATUS', 'INBOUND')),
  direction TEXT NOT NULL DEFAULT 'OUTBOUND' CHECK (direction IN ('OUTBOUND', 'INBOUND', 'INTERNAL')),
  result TEXT CHECK (result IN ('NO_ANSWER', 'CALLBACK', 'INTERESTED', 'REFUSED', 'EXCLUSION', 'DONE')),
  note TEXT,
  occurred_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_activities_company ON activities(company_id, occurred_at DESC);
CREATE INDEX idx_activities_occurred ON activities(occurred_at);

CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  company_id TEXT REFERENCES companies(id) ON DELETE CASCADE,
  opportunity_id TEXT REFERENCES opportunities(id) ON DELETE SET NULL,
  owner_id TEXT REFERENCES users(id),
  title TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('PHONE', 'EMAIL', 'MEETING', 'INTERNAL')),
  due_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('OPEN', 'DONE', 'CANCELLED')),
  priority TEXT NOT NULL DEFAULT 'NORMAL' CHECK (priority IN ('LOW', 'NORMAL', 'HIGH')),
  reminder_at TEXT,
  followup_index INTEGER,
  cancel_reason TEXT,
  completed_at TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_tasks_status_due ON tasks(status, due_at);
CREATE INDEX idx_tasks_company ON tasks(company_id);

CREATE TABLE contact_permissions (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  contact_id TEXT REFERENCES contacts(id) ON DELETE CASCADE,
  channel TEXT NOT NULL CHECK (channel IN ('PHONE', 'EMAIL')),
  basis TEXT NOT NULL CHECK (basis IN ('EXPRESS_CONSENT', 'IMPLIED_PUBLISHED', 'IMPLIED_BUSINESS_RELATIONSHIP', 'B2B_PHONE_EXEMPTION_REVIEWED', 'OTHER_DOCUMENTED')),
  evidence_ref TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('UNKNOWN', 'VERIFIED', 'EXPIRED', 'REVOKED')),
  obtained_at TEXT,
  reviewed_at TEXT,
  expires_at TEXT,
  reviewed_by TEXT REFERENCES users(id),
  conditions_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_permissions_company ON contact_permissions(company_id, channel);

CREATE TABLE suppressions (
  id TEXT PRIMARY KEY,
  company_id TEXT REFERENCES companies(id) ON DELETE SET NULL,
  channel TEXT NOT NULL CHECK (channel IN ('ALL', 'PHONE', 'EMAIL')),
  normalized_value_hash TEXT,
  -- Identifiants externes hachés (HMAC) pour bloquer la « résurrection » lors d'un réimport.
  external_id_hash TEXT,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL,
  actor_id TEXT REFERENCES users(id),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
);
CREATE INDEX idx_suppressions_company ON suppressions(company_id, active);
CREATE INDEX idx_suppressions_hash ON suppressions(channel, normalized_value_hash);
CREATE INDEX idx_suppressions_extid ON suppressions(external_id_hash);

CREATE TABLE proposals (
  id TEXT PRIMARY KEY,
  opportunity_id TEXT NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
  offer_id TEXT REFERENCES offers(id),
  offer_snapshot_json TEXT NOT NULL,
  one_time_cents INTEGER NOT NULL CHECK (one_time_cents >= 0),
  monthly_cents INTEGER NOT NULL CHECK (monthly_cents >= 0),
  discount_cents INTEGER NOT NULL DEFAULT 0 CHECK (discount_cents >= 0),
  duration_months INTEGER,
  status TEXT NOT NULL CHECK (status IN ('DRAFT', 'SENT', 'ACCEPTED', 'REFUSED', 'EXPIRED')),
  sent_at TEXT,
  expires_at TEXT,
  decided_at TEXT,
  demo_url TEXT,
  notes TEXT,
  idempotency_key TEXT UNIQUE,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_proposals_opportunity ON proposals(opportunity_id);

CREATE TABLE jobs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('SEARCH', 'AUDIT')),
  state TEXT NOT NULL CHECK (state IN ('QUEUED', 'RUNNING', 'PAUSED', 'COMPLETED', 'PARTIAL', 'FAILED', 'CANCELLED')),
  provider TEXT NOT NULL,
  parameters_json TEXT NOT NULL,
  counters_json TEXT NOT NULL DEFAULT '{}',
  cancel_requested INTEGER NOT NULL DEFAULT 0,
  pause_reason TEXT,
  created_by TEXT REFERENCES users(id),
  budget_cents INTEGER NOT NULL,
  estimate_json TEXT NOT NULL,
  idempotency_key TEXT UNIQUE,
  created_at TEXT NOT NULL,
  started_at TEXT,
  ended_at TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_jobs_created ON jobs(created_at DESC);

CREATE TABLE job_items (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL CHECK (state IN ('PENDING', 'RUNNING', 'SUCCESS', 'RETRYABLE_ERROR', 'FINAL_ERROR', 'SKIPPED', 'CANCELLED')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT,
  lease_until TEXT,
  error_code TEXT,
  error_detail TEXT,
  result_json TEXT,
  updated_at TEXT NOT NULL,
  UNIQUE (job_id, company_id)
);
CREATE INDEX idx_job_items_state ON job_items(state, next_attempt_at);
CREATE INDEX idx_job_items_job ON job_items(job_id, state);

CREATE TABLE api_usage (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  job_id TEXT REFERENCES jobs(id) ON DELETE SET NULL,
  job_item_id TEXT REFERENCES job_items(id) ON DELETE SET NULL,
  request_key TEXT NOT NULL UNIQUE,
  units INTEGER NOT NULL,
  reserved_cost_micros INTEGER NOT NULL,
  actual_cost_micros INTEGER,
  currency TEXT NOT NULL DEFAULT 'CAD',
  state TEXT NOT NULL CHECK (state IN ('RESERVED', 'COMMITTED', 'RELEASED', 'UNCERTAIN')),
  day TEXT NOT NULL,
  month TEXT NOT NULL,
  occurred_at TEXT NOT NULL
);
CREATE INDEX idx_api_usage_provider ON api_usage(provider, occurred_at);
CREATE INDEX idx_api_usage_month ON api_usage(month, state);
CREATE INDEX idx_api_usage_day ON api_usage(day, provider);
CREATE INDEX idx_api_usage_job ON api_usage(job_id);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL,
  updated_by TEXT
);

CREATE TABLE audit_log (
  id TEXT PRIMARY KEY,
  actor_id TEXT,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  safe_metadata_json TEXT NOT NULL DEFAULT '{}',
  request_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_audit_log_created ON audit_log(created_at);
CREATE INDEX idx_audit_log_entity ON audit_log(entity_type, entity_id);

CREATE TABLE idempotency_keys (
  key TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- Sources de référence (non réelles tant qu'elles ne sont pas approuvées par l'administrateur).
INSERT INTO sources (id, name, kind, terms_url, permitted_use, exportable_fields_json, retention_days, approval_status, created_at, updated_at) VALUES
 ('src_rbq', 'RBQ — licences actives (Données Québec)', 'OPEN_DATA', 'https://www.donneesquebec.ca/recherche/dataset/licencesactives',
  'Licence de réutilisation à confirmer par l''administrateur avant usage réel (AC20).',
  '["legal_name","trade_name","municipality","region","rbq_number","license_categories","source_date"]', NULL, 'PENDING', '2026-12-05T00:00:00.000Z', '2026-12-05T00:00:00.000Z'),
 ('src_manual', 'Saisie manuelle par un administrateur', 'MANUAL', NULL,
  'Données professionnelles saisies et vérifiées par une personne autorisée.',
  '["legal_name","trade_name","municipality","region","website","web_status"]', NULL, 'APPROVED', '2026-12-05T00:00:00.000Z', '2026-12-05T00:00:00.000Z'),
 ('src_audit_http', 'Audit HTTP/HTML léger (http-html-v1)', 'AUDIT', NULL,
  'Observations minimales de pages publiques du domaine officiel validé ; HTML non archivé.',
  '[]', 90, 'APPROVED', '2026-12-05T00:00:00.000Z', '2026-12-05T00:00:00.000Z'),
 ('src_mock_search', 'Recherche simulée (mock, démo)', 'DEMO', NULL,
  'Résultats fictifs pour le développement uniquement.', '[]', 30, 'APPROVED', '2026-12-05T00:00:00.000Z', '2026-12-05T00:00:00.000Z'),
 ('src_brave', 'Brave Search API', 'SEARCH_API', 'https://brave.com/search/api/',
  'Désactivé : droits de stockage et plan à valider (§3.2).', '[]', NULL, 'PENDING', '2026-12-05T00:00:00.000Z', '2026-12-05T00:00:00.000Z'),
 ('src_demo', 'Données de démonstration fictives', 'DEMO', NULL,
  'Données inventées, jamais utilisées dans les KPI réels.', '["legal_name","trade_name","municipality","region"]', NULL, 'APPROVED', '2026-12-05T00:00:00.000Z', '2026-12-05T00:00:00.000Z');

-- Offres initiales (configurables, à confirmer — §1.1). Prix en cents CAD, taxes exclues.
INSERT INTO offers (id, code, name, description, one_time_cents, setup_fee_cents, monthly_cents, currency, taxes_included, active, version, created_at, updated_at) VALUES
 ('off_essentiel', 'ESSENTIEL', 'Essentiel', 'Contenu du forfait à définir par l''administrateur (valeur de cadrage, à confirmer).', 150000, NULL, 12900, 'CAD', 0, 1, 1, '2026-12-05T00:00:00.000Z', '2026-12-05T00:00:00.000Z'),
 ('off_plus', 'PLUS', 'Plus', 'Contenu du forfait à définir par l''administrateur (valeur de cadrage, à confirmer).', 250000, NULL, 29900, 'CAD', 0, 1, 1, '2026-12-05T00:00:00.000Z', '2026-12-05T00:00:00.000Z'),
 ('off_complet', 'COMPLET', 'Complet', 'Contenu du forfait à définir par l''administrateur (valeur de cadrage, à confirmer).', 350000, NULL, 49900, 'CAD', 0, 1, 1, '2026-12-05T00:00:00.000Z', '2026-12-05T00:00:00.000Z');
