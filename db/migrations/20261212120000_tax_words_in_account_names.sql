-- The familiar tax words (IVA, IRS, RET, TSU, DMR, IMI, IMT, IS) in the names of the accounts they are booked to, so a person can type
-- "TSU" or "DMR" in the Account field and find the right account. Only an account still carrying the standard name is renamed: a
-- name somebody has already changed by hand is left alone. Account numbers and roles do not change.
UPDATE accounts AS a SET name = r.new_name
FROM (VALUES
  ('VAT recoverable (input VAT)', 'VAT recoverable (IVA, input VAT)'),
  ('VAT to be refunded', 'VAT to be refunded (IVA)'),
  ('VAT charged (output VAT)', 'VAT charged (IVA, output VAT)'),
  ('VAT payable: settlement account', 'VAT payable: settlement account (IVA)'),
  ('Withheld income tax payable (IRS and IRC withholding)', 'Withheld income tax payable (IRS, RET retentions, IRC withholding)'),
  ('Social security payable', 'Social security payable (TSU)'),
  ('Other taxes payable (IMI, stamp duty, municipal)', 'Other taxes payable (IMI, IMT, stamp duty IS, municipal)'),
  ('Buildings and improvements', 'Buildings and improvements (including IMT and stamp duty paid on purchase)'),
  ('Wages: site and workshop staff', 'Wages: site and workshop staff (including DMR and TSU employee 11%)'),
  ('Wages: office staff', 'Wages: office staff (including DMR and TSU employee 11%)'),
  ('Employer social security: direct staff', 'Employer social security: direct staff (TSU employer 23.75%)'),
  ('Employer social security: office staff and management', 'Employer social security: office staff and management (TSU employer 23.75%)'),
  ('Stamp duty, fees, licences and permits', 'Stamp duty (IS), fees, licences and permits')
) AS r(old_name, new_name)
WHERE a.name = r.old_name;
