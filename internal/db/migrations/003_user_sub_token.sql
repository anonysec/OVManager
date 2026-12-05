ALTER TABLE User ADD COLUMN sub_token VARCHAR NOT NULL DEFAULT '';
UPDATE User SET sub_token = lower(hex(randomblob(32))) WHERE sub_token IS NULL OR sub_token = '';
CREATE UNIQUE INDEX uq_users_sub_token ON User (sub_token) WHERE sub_token IS NOT NULL AND sub_token <> '';
