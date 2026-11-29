-- A ready source whose file changed: it keeps answering queries until a scan has read it again.
ALTER TABLE sources ADD COLUMN needs_refresh boolean NOT NULL DEFAULT false;
