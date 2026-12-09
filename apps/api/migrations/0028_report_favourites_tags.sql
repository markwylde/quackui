-- Report tags and personal favourites (report-favourites-tags-search). Tags are report metadata
-- outside revisions; favourites are per user and never shown to anyone else.

ALTER TABLE reports ADD COLUMN tags text[] NOT NULL DEFAULT '{}';

CREATE TABLE report_favourites (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  report_id uuid NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, report_id)
);
CREATE INDEX report_favourites_report_idx ON report_favourites (report_id);
