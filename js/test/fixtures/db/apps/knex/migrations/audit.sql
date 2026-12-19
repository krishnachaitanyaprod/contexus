CREATE OR REPLACE FUNCTION audit_label() RETURNS trigger AS $$
BEGIN
  INSERT INTO audit_log (what) VALUES ('label removed');
  RETURN OLD;
END $$ LANGUAGE plpgsql;
