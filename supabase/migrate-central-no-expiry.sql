-- One-time update: central no longer records expiry dates or lot numbers (Add items and Edit item don't ask for them).
-- Run once in the Supabase SQL editor. schema.sql is unchanged. An item marked as having an expiry date would make every
-- delivery of it fail ("Enter the expiry date."), so the marks are cleared. Stock already received keeps its batch dates.
update items set has_expiry = false where has_expiry;
