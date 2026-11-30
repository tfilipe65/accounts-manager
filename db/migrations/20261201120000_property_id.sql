-- A property ID for a property managed for an owner: two letters from the owner's name and a number (CP001 for
-- Chris Paxton). It is shown on reports in place of the owner's name. Unique when set; assigned in the app.
ALTER TABLE projects ADD COLUMN property_no TEXT;
CREATE UNIQUE INDEX projects_property_no_idx ON projects (property_no) WHERE property_no IS NOT NULL;
