ALTER TABLE proposals ADD COLUMN due INTEGER;
ALTER TABLE proposals ADD COLUMN saved INTEGER NOT NULL DEFAULT 0;
CREATE INDEX scheduled_site ON proposals(site,due) WHERE due IS NOT NULL;
CREATE INDEX ticket_status ON tickets(state,ts);
CREATE TABLE uptime (
  site TEXT NOT NULL REFERENCES sites(id), day INTEGER NOT NULL,
  http INTEGER NOT NULL, broken INTEGER NOT NULL, score INTEGER NOT NULL,
  PRIMARY KEY(site,day)
);
CREATE TRIGGER audit_schedule AFTER UPDATE OF due,saved ON proposals
WHEN OLD.due IS NOT NEW.due OR OLD.saved<>NEW.saved
BEGIN
  INSERT INTO audit_log(ts,actor,action,target,previous,current)
  VALUES(unixepoch()*1000,NEW.author,'plan',NEW.site,json_array(OLD.id,OLD.due,OLD.saved),json_array(NEW.id,NEW.due,NEW.saved));
END;
-- Po změně oprávnění nebo konfigurace necháme návrh k nové kontrole.
CREATE TRIGGER cancel_member_plan AFTER DELETE ON memberships BEGIN
  UPDATE proposals SET due=NULL WHERE author=OLD.email AND site=OLD.site AND due IS NOT NULL;
END;
CREATE TRIGGER cancel_site_plan AFTER UPDATE ON sites BEGIN
  UPDATE proposals SET due=NULL WHERE site=OLD.id AND due IS NOT NULL;
END;
CREATE TRIGGER cancel_revoked_plan AFTER UPDATE OF approved_by ON proposals
WHEN OLD.approved_by IS NOT NULL AND NEW.approved_by IS NULL AND NEW.due IS NOT NULL
BEGIN
  UPDATE proposals SET due=NULL WHERE id=NEW.id;
END;
