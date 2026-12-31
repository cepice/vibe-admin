-- Nový formát je oddělený od návrhů uložených v KV. Migrace se
-- provádí až po vyřešení návrhů a zastavení zápisů starého Workeru.
UPDATE proposal_slots SET state='rejected' WHERE state IN ('draft','publishing');

CREATE TABLE proposals (
  site TEXT NOT NULL, author TEXT NOT NULL, id TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL CHECK(state IN ('draft','publishing','done','rejected')),
  commit_sha TEXT, expires INTEGER NOT NULL,
  review INTEGER NOT NULL DEFAULT 0, approved_by TEXT,
  PRIMARY KEY(site,author)
);
CREATE INDEX proposals_expiry ON proposals(expires);
CREATE TABLE proposal_parts (
  id TEXT NOT NULL, part INTEGER NOT NULL, value TEXT NOT NULL,
  PRIMARY KEY(id,part)
);
CREATE TRIGGER discard_old_parts AFTER UPDATE ON proposals
WHEN NEW.id <> OLD.id OR NEW.state IN ('done','rejected')
BEGIN
  DELETE FROM proposal_parts WHERE id=OLD.id;
END;
CREATE TRIGGER discard_expired_parts AFTER DELETE ON proposals
BEGIN
  DELETE FROM proposal_parts WHERE id=OLD.id;
END;

-- Posledních osm časů umožní přesnou klouzavou minutu bez ukládání chatu.
CREATE TABLE chat_limits (
  author TEXT PRIMARY KEY, day INTEGER NOT NULL, hits INTEGER NOT NULL,
  t1 INTEGER NOT NULL, t2 INTEGER, t3 INTEGER, t4 INTEGER,
  t5 INTEGER, t6 INTEGER, t7 INTEGER, t8 INTEGER
);
CREATE TABLE ai_usage (
  id INTEGER PRIMARY KEY, site TEXT NOT NULL, ts INTEGER NOT NULL,
  action TEXT NOT NULL, model TEXT NOT NULL, ok INTEGER NOT NULL, ms INTEGER NOT NULL,
  input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL, micro_neurons INTEGER NOT NULL
);
CREATE INDEX usage_time ON ai_usage(ts);
CREATE INDEX usage_site_time ON ai_usage(site,ts);
CREATE TABLE ai_totals (
  site TEXT PRIMARY KEY, day INTEGER NOT NULL, micro_neurons INTEGER NOT NULL
);
CREATE TABLE model_health (
  model TEXT PRIMARY KEY, kind TEXT NOT NULL, status TEXT NOT NULL,
  checked INTEGER NOT NULL, until INTEGER NOT NULL, ms INTEGER NOT NULL
);
CREATE TABLE model_checks (
  id INTEGER PRIMARY KEY CHECK(id=1), started INTEGER NOT NULL
);
