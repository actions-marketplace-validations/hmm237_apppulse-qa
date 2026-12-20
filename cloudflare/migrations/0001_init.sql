-- AppPulse QA Phase 2 — Cloudflare D1 Schema (SQLite)
-- Apply locally:  npx wrangler d1 migrations apply apppulse-qa-db --local
-- Apply remote:   npx wrangler d1 migrations apply apppulse-qa-db --remote

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  target_url TEXT NOT NULL,
  default_branch TEXT NOT NULL DEFAULT 'main',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS baselines (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  branch TEXT NOT NULL DEFAULT 'main',
  build_label TEXT,
  status TEXT NOT NULL CHECK (status IN ('candidate', 'approved', 'archived')),
  score INTEGER NOT NULL,
  readiness TEXT NOT NULL,
  r2_key TEXT NOT NULL,
  bundle_sha256 TEXT NOT NULL,
  created_at TEXT NOT NULL,
  approved_at TEXT,
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_baselines_project_status
  ON baselines (project_id, branch, status, created_at DESC);

CREATE TABLE IF NOT EXISTS watchdog_monitors (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  interval_hours INTEGER NOT NULL DEFAULT 6,
  min_score INTEGER NOT NULL DEFAULT 85,
  alert_channel TEXT NOT NULL CHECK (alert_channel IN ('none', 'discord', 'slack', 'email')),
  alert_target TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_score INTEGER,
  last_readiness TEXT,
  last_checked_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS watchdog_runs (
  id TEXT PRIMARY KEY,
  monitor_id TEXT NOT NULL,
  score INTEGER NOT NULL,
  readiness TEXT NOT NULL,
  blockers INTEGER NOT NULL,
  warnings INTEGER NOT NULL,
  alert_sent INTEGER NOT NULL DEFAULT 0,
  summary TEXT NOT NULL,
  checked_at TEXT NOT NULL,
  FOREIGN KEY (monitor_id) REFERENCES watchdog_monitors(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_watchdog_runs_monitor
  ON watchdog_runs (monitor_id, checked_at DESC);

CREATE TABLE IF NOT EXISTS subscriptions (
  id TEXT PRIMARY KEY,
  workspace_email TEXT NOT NULL UNIQUE,
  plan TEXT NOT NULL CHECK (plan IN ('free', 'pro', 'team')) DEFAULT 'free',
  stripe_customer_id TEXT,
  stripe_subscription_id TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  current_period_end TEXT,
  updated_at TEXT NOT NULL
);
