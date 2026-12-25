CREATE TABLE admin_sessions (
  token_hash varchar(64) PRIMARY KEY CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  created_at bigint NOT NULL CHECK (created_at >= 0),
  expires_at bigint NOT NULL CHECK (expires_at > created_at)
);

CREATE INDEX admin_auth_expiration ON admin_sessions(expires_at);
