CREATE TABLE UserExpiryAlert (
  user_id INTEGER NOT NULL,
  step INTEGER NOT NULL,
  expires_on TEXT NOT NULL,
  sent_at REAL NOT NULL,
  PRIMARY KEY (user_id, step, expires_on)
);
