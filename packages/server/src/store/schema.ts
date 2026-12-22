export const SCHEMA_VERSION = 17;

export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  applied_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS web_pairing (
  code TEXT PRIMARY KEY,
  proof_hash TEXT NOT NULL UNIQUE,
  expires INTEGER NOT NULL,
  approved INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS web_devices (
  token_hash TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS acp_devices (
  code TEXT PRIMARY KEY,
  proof_hash TEXT UNIQUE,
  approved INTEGER NOT NULL DEFAULT 0,
  repo_id TEXT,
  token_hash TEXT UNIQUE,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS work_projects (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, members TEXT NOT NULL CHECK(json_valid(members))
);
CREATE TABLE IF NOT EXISTS work_items (
 id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES work_projects(id), objective TEXT NOT NULL,
 acceptance TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS work_members (
 item_id TEXT NOT NULL REFERENCES work_items(id), repo_id TEXT NOT NULL, base TEXT NOT NULL CHECK(base IN ('head','upstream')),
 sha TEXT NOT NULL, request_id TEXT NOT NULL UNIQUE, PRIMARY KEY(item_id,repo_id)
);
CREATE TABLE IF NOT EXISTS work_github (
 item_id TEXT NOT NULL REFERENCES work_items(id),url TEXT NOT NULL,state TEXT NOT NULL,checked_at INTEGER NOT NULL, PRIMARY KEY(item_id,url)
);
CREATE TABLE IF NOT EXISTS work_leads (
 item_id TEXT PRIMARY KEY,repo_id TEXT NOT NULL,
 FOREIGN KEY(item_id,repo_id) REFERENCES work_members(item_id,repo_id)
);
CREATE TABLE IF NOT EXISTS work_reviews (
 item_id TEXT NOT NULL,repo_id TEXT NOT NULL,revision TEXT NOT NULL,note TEXT NOT NULL,created_at INTEGER NOT NULL,
 PRIMARY KEY(item_id,repo_id,revision), FOREIGN KEY(item_id,repo_id) REFERENCES work_members(item_id,repo_id)
);
CREATE TABLE IF NOT EXISTS work_acceptances (
 item_id TEXT NOT NULL REFERENCES work_items(id),revision TEXT NOT NULL,created_at INTEGER NOT NULL, PRIMARY KEY(item_id,revision)
);
CREATE TABLE IF NOT EXISTS work_references (
 item_id TEXT NOT NULL, repo_id TEXT NOT NULL, PRIMARY KEY(item_id,repo_id),
 FOREIGN KEY(item_id,repo_id) REFERENCES work_members(item_id,repo_id)
);
CREATE TABLE IF NOT EXISTS work_environments (
 item_id TEXT NOT NULL,repo_id TEXT NOT NULL,version INTEGER NOT NULL, recipe TEXT NOT NULL,
 image TEXT NOT NULL,seconds INTEGER NOT NULL,PRIMARY KEY(item_id,repo_id,version),
 FOREIGN KEY(item_id,repo_id) REFERENCES work_members(item_id,repo_id)
);
CREATE TABLE IF NOT EXISTS work_checks (
 seq INTEGER PRIMARY KEY AUTOINCREMENT,item_id TEXT NOT NULL,repo_id TEXT NOT NULL,
 version INTEGER NOT NULL,receipt TEXT NOT NULL CHECK(json_valid(receipt)),
 FOREIGN KEY(item_id,repo_id,version) REFERENCES work_environments(item_id,repo_id,version)
);
CREATE INDEX IF NOT EXISTS check_by_work ON work_checks(item_id,repo_id,version,seq DESC);
CREATE TABLE IF NOT EXISTS project_groups (
  id TEXT PRIMARY KEY,
  version INTEGER NOT NULL,
  selection TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS project_check_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  repo_id TEXT NOT NULL,
  sha TEXT NOT NULL,
  receipt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_project_check_target ON project_check_log(repo_id,sha,seq DESC);

CREATE TABLE IF NOT EXISTS project_sync_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  repo_id TEXT NOT NULL,
  branch TEXT NOT NULL,
  upstream TEXT NOT NULL,
  ok INTEGER NOT NULL CHECK (ok IN (0, 1)),
  message TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_project_sync_target
  ON project_sync_log(repo_id,branch,upstream,seq DESC);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  external_chat_id TEXT UNIQUE,
  repo_id TEXT NOT NULL,
  repo_path TEXT NOT NULL,
  worktree_path TEXT NOT NULL,
  execution_mode TEXT NOT NULL,
  workflow_mode TEXT NOT NULL,
  harness_version TEXT NOT NULL,
  status TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 0,
  plan_json TEXT,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS session_drafts (
  session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK (version > 0),
  content_json TEXT NOT NULL CHECK (json_valid(content_json) AND json_type(content_json) = 'text')
);

CREATE TABLE IF NOT EXISTS workspace_submissions (
  request_id TEXT PRIMARY KEY,
  digest TEXT NOT NULL,
  session_id TEXT NOT NULL UNIQUE REFERENCES sessions(id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  session_seq INTEGER NOT NULL,
  agent_run_id TEXT NOT NULL,
  source_client TEXT NOT NULL,
  event_type TEXT NOT NULL,
  checkpoint_sha TEXT,
  payload_json TEXT NOT NULL,
  payload_sha256 TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (session_id, session_seq),
  FOREIGN KEY (session_id) REFERENCES sessions (id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS side_chat_leases (
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE RESTRICT,
  side_id TEXT NOT NULL,
  owner TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (session_id, side_id)
);
CREATE INDEX IF NOT EXISTS idx_side_chat_expiry ON side_chat_leases (expires_at);

CREATE TABLE IF NOT EXISTS side_chat_turns (
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE RESTRICT,
  side_id TEXT NOT NULL,
  turn INTEGER NOT NULL CHECK (turn > 0),
  message_id TEXT NOT NULL,
  source_seq INTEGER NOT NULL REFERENCES events(seq) ON DELETE RESTRICT,
  excerpt TEXT NOT NULL,
  question TEXT NOT NULL,
  answer TEXT NOT NULL,
  PRIMARY KEY (session_id, side_id, turn),
  UNIQUE (session_id, side_id, message_id)
);

CREATE INDEX IF NOT EXISTS idx_session_chat_seq ON events(session_id, seq) WHERE event_type = 'SESSION_CHAT';
CREATE UNIQUE INDEX IF NOT EXISTS idx_session_chat_turn ON events(session_id,json_extract(payload_json,'$.messageId'),json_extract(payload_json,'$.role')) WHERE event_type = 'SESSION_CHAT' AND json_extract(payload_json,'$.messageId') IS NOT NULL;

CREATE TABLE IF NOT EXISTS agent_runs (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  parent_run_id TEXT,
  role TEXT NOT NULL,
  worktree_path TEXT,
  model_id TEXT NOT NULL,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  cached_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  wall_time_ms INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  lease_expires_at INTEGER,
  last_heartbeat_at INTEGER,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (session_id) REFERENCES sessions (id) ON DELETE RESTRICT,
  FOREIGN KEY (parent_run_id) REFERENCES agent_runs (id) ON DELETE RESTRICT
);

-- Private, expiring tool output, deliberately outside the immutable event stream.
CREATE TABLE IF NOT EXISTS context_evidence (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  agent_run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  worktree_hash TEXT NOT NULL,
  call_hash TEXT NOT NULL,
  tool TEXT NOT NULL,
  encoding TEXT NOT NULL CHECK (encoding IN ('text','json')),
  digest TEXT NOT NULL,
  content TEXT NOT NULL CHECK (length(CAST(content AS BLOB)) BETWEEN 1 AND 131072),
  bytes INTEGER NOT NULL CHECK (bytes = length(CAST(content AS BLOB))),
  expires_at INTEGER NOT NULL,
  UNIQUE(agent_run_id, call_hash)
);
CREATE INDEX IF NOT EXISTS idx_evidence_expiry ON context_evidence(expires_at);
CREATE TRIGGER IF NOT EXISTS clear_run_evidence
AFTER UPDATE OF status, worktree_path ON agent_runs
WHEN NEW.status != 'running' OR NEW.worktree_path IS NOT OLD.worktree_path
BEGIN
  DELETE FROM context_evidence WHERE agent_run_id=NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS clear_session_evidence
AFTER UPDATE OF status, worktree_path ON sessions
WHEN NEW.status IN ('COMPLETED','FAILED') OR NEW.worktree_path IS NOT OLD.worktree_path
BEGIN
  DELETE FROM context_evidence WHERE session_id=NEW.id;
END;
DELETE FROM context_evidence WHERE expires_at <= CAST(unixepoch('subsec')*1000 AS INTEGER);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  assigned_run_id TEXT,
  title TEXT NOT NULL,
  status TEXT NOT NULL,
  artifact_json TEXT,
  attempt INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  lease_expires_at INTEGER,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (session_id) REFERENCES sessions (id) ON DELETE RESTRICT,
  FOREIGN KEY (assigned_run_id) REFERENCES agent_runs (id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS task_dependencies (
  task_id TEXT NOT NULL,
  depends_on TEXT NOT NULL,
  PRIMARY KEY (task_id, depends_on),
  FOREIGN KEY (task_id) REFERENCES tasks (id) ON DELETE CASCADE,
  FOREIGN KEY (depends_on) REFERENCES tasks (id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS checkpoints (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  sha TEXT NOT NULL,
  parent_sha TEXT NOT NULL,
  tree_sha TEXT NOT NULL,
  label TEXT NOT NULL,
  event_seq INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE (session_id, sha),
  FOREIGN KEY (session_id) REFERENCES sessions (id) ON DELETE RESTRICT,
  FOREIGN KEY (event_seq) REFERENCES events (seq) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS steering_messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  source_client TEXT NOT NULL,
  content TEXT NOT NULL,
  consumed_at INTEGER,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (session_id) REFERENCES sessions (id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS steering_skills (
  steering_id TEXT PRIMARY KEY REFERENCES steering_messages(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  source TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS evolution_proposals (
  id TEXT PRIMARY KEY,
  session_id TEXT,
  title TEXT NOT NULL,
  baseline_manifest_json TEXT NOT NULL,
  proposed_manifest_json TEXT NOT NULL,
  rationale TEXT NOT NULL,
  metrics_json TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (session_id) REFERENCES sessions (id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS evolution_replays (
  id TEXT PRIMARY KEY,
  proposal_id TEXT NOT NULL,
  session_id TEXT,
  baseline_result_json TEXT NOT NULL,
  candidate_result_json TEXT NOT NULL,
  passed INTEGER NOT NULL,
  wall_time_ms INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (proposal_id) REFERENCES evolution_proposals (id) ON DELETE RESTRICT,
  FOREIGN KEY (session_id) REFERENCES sessions (id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS goals (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  title TEXT NOT NULL,
  acceptance_criteria_json TEXT NOT NULL,
  priority TEXT NOT NULL,
  verifier_agent TEXT NOT NULL,
  depends_on_json TEXT NOT NULL,
  status TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  authored_by TEXT NOT NULL,
  superseded_by TEXT,
  verification_note TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (session_id) REFERENCES sessions (id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS goal_option_sets (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  proposed_by TEXT NOT NULL,
  groups_json TEXT NOT NULL,
  status TEXT NOT NULL,
  selected_options_json TEXT,
  custom_notes_json TEXT,
  auto_selected INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER,
  FOREIGN KEY (session_id) REFERENCES sessions (id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS goal_option_deadlines (
  option_id TEXT PRIMARY KEY REFERENCES goal_option_sets(id) ON DELETE CASCADE,
  proposal_seq INTEGER NOT NULL REFERENCES events(seq),
  due_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS queued_prompts (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  source_client TEXT NOT NULL,
  content TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  dispatched_at INTEGER,
  FOREIGN KEY (session_id) REFERENCES sessions (id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_events_session_seq ON events (session_id, session_seq);
CREATE INDEX IF NOT EXISTS idx_events_session_kind ON events(session_id,event_type,session_seq DESC);
CREATE INDEX IF NOT EXISTS idx_tasks_session_status ON tasks (session_id, status);
CREATE INDEX IF NOT EXISTS idx_checkpoints_session ON checkpoints (session_id, created_at);
CREATE INDEX IF NOT EXISTS idx_steering_session ON steering_messages (session_id, created_at);
CREATE INDEX IF NOT EXISTS idx_evolution_status ON evolution_proposals (status, updated_at);
CREATE INDEX IF NOT EXISTS idx_goals_session ON goals (session_id, created_at);
CREATE INDEX IF NOT EXISTS idx_goal_option_sets_session ON goal_option_sets (session_id, created_at);
CREATE INDEX IF NOT EXISTS idx_queued_prompts_session ON queued_prompts (session_id, status, created_at);
`;
