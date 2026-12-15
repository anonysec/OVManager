-- Single-admin model: delegated Telegram admins were removed; the admin
-- chat ID in Setting (owner_telegram_id column) is the only administrator.
DROP TABLE IF EXISTS TelegramAdmin;
