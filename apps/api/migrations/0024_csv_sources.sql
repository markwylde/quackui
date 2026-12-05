-- CSV sources: the read settings an admin chose, bumped on every save so an introspection started
-- with older settings never publishes, and the dialect the last introspection read the file with.
ALTER TABLE sources ADD COLUMN csv_settings jsonb;
ALTER TABLE sources ADD COLUMN csv_settings_version integer NOT NULL DEFAULT 0;
ALTER TABLE source_catalogs ADD COLUMN csv_dialect jsonb;
