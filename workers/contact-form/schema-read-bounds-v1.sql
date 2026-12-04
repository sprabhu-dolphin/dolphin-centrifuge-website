-- Read bounds (owner order 2026-12-04, "make sure this never ever happens again"). Every index here is additive; the
-- Worker works without them (slower), so applying this file is safe at any moment. Cost: one row written per existing row
-- per index, once, and one extra row written per new lead for each submissions index.
--
-- submissions: date-range reads (dashboard, daily monitor, weekly report) and the lead reconnect check.
CREATE INDEX IF NOT EXISTS idx_submissions_created_at ON submissions(created_at);
CREATE INDEX IF NOT EXISTS idx_submissions_email_lower ON submissions(LOWER(email));
CREATE INDEX IF NOT EXISTS idx_submissions_company_lower ON submissions(LOWER(company));
-- The same normalisation as phoneNormSql() in index.js; the expression must stay identical for SQLite to use the index.
CREATE INDEX IF NOT EXISTS idx_submissions_phone_norm ON submissions(
  REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(phone,' ',''),'-',''),'(',''),')',''),'.',''),'+',''));
-- visitor_profiles: partial index, only profiles that have a contact phone are stored in it (phone-call matching).
CREATE INDEX IF NOT EXISTS idx_visitor_profiles_contact_phone_norm ON visitor_profiles(
  REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(contact_phone,' ',''),'-',''),'(',''),')',''),'.',''),'+',''))
  WHERE contact_phone != '';
