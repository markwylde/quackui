-- Report revisions (report-version-history): the kept snapshots of each save, the current one
-- included, newest QUACKUI_REPORT_REVISIONS per report. The primary key serves retention and
-- the image purge.
CREATE TABLE report_revisions (
  report_id uuid NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  revision integer NOT NULL,
  name text NOT NULL,
  description text,
  definition jsonb NOT NULL,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (report_id, revision)
);
CREATE INDEX report_revisions_created_by_idx ON report_revisions (created_by);

INSERT INTO report_revisions (report_id, revision, name, description, definition, created_by, created_at)
SELECT id, revision, name::text, description, definition, updated_by, updated_at FROM reports;
