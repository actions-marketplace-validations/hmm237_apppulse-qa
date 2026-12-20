-- AppPulse QA Phase 2.5 — Multi-Tenant Workspace Isolation
-- Apply locally:  npx wrangler d1 migrations apply apppulse-qa-db --local
-- Apply remote:   npx wrangler d1 migrations apply apppulse-qa-db --remote

ALTER TABLE projects ADD COLUMN workspace_id TEXT NOT NULL DEFAULT 'public';
ALTER TABLE baselines ADD COLUMN workspace_id TEXT NOT NULL DEFAULT 'public';
ALTER TABLE watchdog_monitors ADD COLUMN workspace_id TEXT NOT NULL DEFAULT 'public';

CREATE INDEX IF NOT EXISTS idx_baselines_workspace
  ON baselines (workspace_id, project_id, branch, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_monitors_workspace
  ON watchdog_monitors (workspace_id, created_at DESC);
