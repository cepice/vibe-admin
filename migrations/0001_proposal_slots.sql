-- Obsah návrhu zůstává jednu hodinu v KV. D1 rozhoduje o platné verzi.
CREATE TABLE proposal_slots (
  site TEXT NOT NULL,
  author TEXT NOT NULL,
  id TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('draft', 'publishing', 'done', 'rejected')),
  commit_sha TEXT,
  expires INTEGER NOT NULL,
  PRIMARY KEY (site, author)
);
