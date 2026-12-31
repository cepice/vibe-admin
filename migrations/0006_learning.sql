ALTER TABLE proposals ADD COLUMN model TEXT;
ALTER TABLE proposals ADD COLUMN restoration INTEGER NOT NULL DEFAULT 0;
ALTER TABLE site_notes ADD COLUMN created INTEGER NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX vote_once ON feedback(site,proposal);
CREATE INDEX feedback_time ON feedback(ts);
CREATE INDEX pending_note_time ON site_notes(created) WHERE approved_by IS NULL;
CREATE TABLE outcomes (
 proposal TEXT PRIMARY KEY, site TEXT NOT NULL, author TEXT NOT NULL,
 model TEXT, outcome TEXT NOT NULL, ts INTEGER NOT NULL, sha TEXT
);
CREATE INDEX outcomes_site ON outcomes(site,ts);
CREATE INDEX outcomes_time ON outcomes(ts);
CREATE TABLE tool_errors(site TEXT,tool TEXT,ts INTEGER);
CREATE INDEX errors_time ON tool_errors(ts);
CREATE TRIGGER proposal_outcome AFTER UPDATE OF state ON proposals
WHEN NEW.state IN ('done','rejected') AND OLD.state<>NEW.state
BEGIN
 INSERT INTO outcomes VALUES(NEW.id,NEW.site,NEW.author,NEW.model,
 CASE WHEN NEW.state='done' AND NEW.restoration=1 THEN 'restored' ELSE NEW.state END,
 unixepoch()*1000,NEW.commit_sha);
END;
