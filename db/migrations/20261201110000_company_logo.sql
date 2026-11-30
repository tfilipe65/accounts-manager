-- The company logo: uploaded in Settings, printed at the top of every printable page. One per company (this table
-- exists once in each company's own database). The image is kept as base64 text; logo_updated_at is the cache-buster.
ALTER TABLE app_settings
  ADD COLUMN logo_type TEXT,
  ADD COLUMN logo_data TEXT,
  ADD COLUMN logo_updated_at TIMESTAMPTZ;
