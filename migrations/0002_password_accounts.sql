ALTER TABLE users ADD COLUMN password_hash TEXT;
ALTER TABLE users ADD COLUMN deleted_at INTEGER;

CREATE TRIGGER revoke_changed_user_sessions
AFTER UPDATE OF active, deleted_at, invite_hash ON users
WHEN NEW.active = 0 OR NEW.deleted_at IS NOT NULL
  OR (NEW.invite_hash IS NOT NULL AND NEW.invite_hash IS NOT OLD.invite_hash)
BEGIN
  DELETE FROM sessions WHERE user_id = NEW.id;
END;
