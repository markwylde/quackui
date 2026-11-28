-- Report images, and the sections a run's Max rows cut.
CREATE TABLE report_images (
  report_id uuid NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  mime text NOT NULL CHECK (mime IN ('image/png', 'image/jpeg', 'image/webp')),
  bytes bytea NOT NULL,
  width integer NOT NULL,
  height integer NOT NULL,
  size integer NOT NULL,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (report_id, id)
);
CREATE INDEX report_images_created_idx ON report_images (created_at);

ALTER TABLE run_queries ADD COLUMN limited_partitions jsonb;
