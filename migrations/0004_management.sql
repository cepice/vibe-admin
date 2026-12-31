CREATE TABLE users (
 email TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 1,
 owner INTEGER NOT NULL DEFAULT 0 CHECK(owner IN (0,1))
);
CREATE UNIQUE INDEX one_owner ON users(owner) WHERE owner=1;
CREATE TABLE sites (id TEXT PRIMARY KEY, enabled INTEGER NOT NULL, config TEXT NOT NULL CHECK(json_valid(config)));
CREATE UNIQUE INDEX site_repo ON sites(lower(json_extract(config,'$.repo')));
CREATE TABLE memberships (
 email TEXT REFERENCES users(email), site TEXT REFERENCES sites(id),
 role TEXT NOT NULL CHECK(role IN ('admin','editor','review')), PRIMARY KEY(email,site)
);
CREATE TABLE settings (id TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE audit_log (id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, actor TEXT NOT NULL,
 action TEXT NOT NULL, target TEXT NOT NULL, previous TEXT, current TEXT);
CREATE INDEX audit_target ON audit_log(target,id);
CREATE TABLE health_checks (site TEXT REFERENCES sites(id), kind TEXT, ts INTEGER, result TEXT, PRIMARY KEY(site,kind));
CREATE TABLE feedback (id INTEGER PRIMARY KEY, site TEXT REFERENCES sites(id), proposal TEXT, ts INTEGER, rating INTEGER, reason TEXT);
CREATE TABLE site_notes (id INTEGER PRIMARY KEY, site TEXT REFERENCES sites(id), note TEXT, approved_by TEXT);
CREATE TABLE tickets (id INTEGER PRIMARY KEY, site TEXT REFERENCES sites(id), author TEXT, ts INTEGER, message TEXT, state TEXT);
CREATE TRIGGER audit_proposal AFTER UPDATE ON proposals
WHEN NEW.state<>OLD.state OR (NEW.approved_by IS NOT NULL AND NEW.approved_by IS NOT OLD.approved_by) OR NEW.id<>OLD.id
BEGIN
 INSERT INTO audit_log(ts,actor,action,target,previous,current)
 VALUES(unixepoch()*1000,CASE WHEN NEW.approved_by IS NOT OLD.approved_by THEN coalesce(NEW.approved_by,NEW.author) ELSE NEW.author END,'proposal',NEW.site,
 json_array(OLD.id,OLD.state,OLD.commit_sha,OLD.approved_by),json_array(NEW.id,NEW.state,NEW.commit_sha,NEW.approved_by));
END;
CREATE TRIGGER audit_draft AFTER INSERT ON proposals BEGIN
 INSERT INTO audit_log(ts,actor,action,target,current)
 VALUES(unixepoch()*1000,NEW.author,'proposal',NEW.site,json_array(NEW.id,NEW.state));
END;
