-- Staré návrhy nemají výsledek bezpečnostní kontroly. Nic z nich nezveřejňovat.
ALTER TABLE proposal_slots ADD COLUMN review INTEGER NOT NULL DEFAULT 0;
ALTER TABLE proposal_slots ADD COLUMN approved_by TEXT;
UPDATE proposal_slots SET state='rejected' WHERE state IN ('draft','publishing');

-- Čítače se přepisují na místě, historie požadavků se neukládá.
CREATE TABLE request_limits (
  site TEXT NOT NULL,
  scope TEXT NOT NULL,
  window_id INTEGER NOT NULL,
  hits INTEGER NOT NULL,
  PRIMARY KEY (site, scope)
);
