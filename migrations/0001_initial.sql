CREATE TABLE schools (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL
);

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id),
  username TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('admin', 'scanner')),
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0, 1)),
  invite_hash TEXT,
  invite_expires INTEGER,
  UNIQUE(school_id, username),
  UNIQUE(school_id, id)
);
CREATE TABLE passkeys (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  public_key TEXT NOT NULL,
  counter INTEGER NOT NULL,
  transports TEXT NOT NULL
);
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  expires INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);
CREATE TABLE challenges (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  operation TEXT NOT NULL CHECK(operation IN ('register', 'login')),
  challenge TEXT NOT NULL,
  invite_hash TEXT,
  expires INTEGER NOT NULL
);
CREATE INDEX challenges_expiry ON challenges(expires);

CREATE TABLE members (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id),
  identifier TEXT NOT NULL,
  name TEXT NOT NULL,
  gender TEXT NOT NULL CHECK(gender IN ('L', 'P')),
  type TEXT NOT NULL CHECK(type IN ('student', 'teacher')),
  class_name TEXT NOT NULL,
  card TEXT NOT NULL UNIQUE,
  created_on TEXT NOT NULL,
  inactive_on TEXT,
  UNIQUE(school_id, id),
  UNIQUE(school_id, identifier)
);
CREATE INDEX members_filters ON members(school_id, type, class_name, name);
CREATE TABLE member_classes (
  school_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  effective_on TEXT NOT NULL,
  class_name TEXT NOT NULL,
  PRIMARY KEY(school_id, member_id, effective_on),
  FOREIGN KEY(school_id, member_id) REFERENCES members(school_id, id)
);
CREATE TABLE rules (
  school_id TEXT NOT NULL REFERENCES schools(id),
  type TEXT NOT NULL CHECK(type IN ('student', 'teacher')),
  effective_on TEXT NOT NULL,
  deadline TEXT NOT NULL,
  checkout TEXT NOT NULL,
  PRIMARY KEY(school_id, type, effective_on)
);
CREATE TABLE calendar (
  school_id TEXT NOT NULL REFERENCES schools(id),
  date TEXT NOT NULL,
  effective INTEGER NOT NULL CHECK(effective IN (0, 1)),
  label TEXT NOT NULL,
  PRIMARY KEY(school_id, date)
);
CREATE TABLE academic_years (
  school_id TEXT NOT NULL REFERENCES schools(id),
  name TEXT NOT NULL,
  start_on TEXT NOT NULL,
  end_on TEXT NOT NULL,
  PRIMARY KEY(school_id, start_on)
);

CREATE TABLE attendance (
  school_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  date TEXT NOT NULL,
  check_in INTEGER,
  check_out INTEGER,
  deadline TEXT,
  checkout_rule TEXT,
  alpha INTEGER NOT NULL DEFAULT 0,
  manual TEXT CHECK(manual IN ('H', 'S', 'I', 'D', 'A')),
  notes TEXT,
  PRIMARY KEY(school_id, member_id, date),
  FOREIGN KEY(school_id, member_id) REFERENCES members(school_id, id)
);
CREATE INDEX attendance_reports ON attendance(school_id, date, member_id);
CREATE TABLE scans (
  school_id TEXT NOT NULL,
  id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  mode TEXT NOT NULL CHECK(mode IN ('in', 'out')),
  date TEXT NOT NULL,
  occurred_at INTEGER NOT NULL,
  received_at INTEGER NOT NULL,
  flagged INTEGER NOT NULL DEFAULT 0 CHECK(flagged IN (0, 1)),
  deadline TEXT NOT NULL,
  checkout_rule TEXT NOT NULL,
  PRIMARY KEY(school_id, id),
  FOREIGN KEY(school_id, member_id) REFERENCES members(school_id, id),
  FOREIGN KEY(school_id, user_id) REFERENCES users(school_id, id)
);
CREATE TRIGGER project_scan AFTER INSERT ON scans WHEN NEW.flagged = 0
BEGIN
  INSERT INTO attendance(school_id, member_id, date, check_in, check_out, deadline, checkout_rule)
  VALUES(NEW.school_id, NEW.member_id, NEW.date,
    CASE WHEN NEW.mode = 'in' THEN NEW.occurred_at END,
    CASE WHEN NEW.mode = 'out' THEN NEW.occurred_at END, NEW.deadline, NEW.checkout_rule)
  ON CONFLICT(school_id, member_id, date) DO UPDATE SET
    deadline = CASE WHEN excluded.check_in IS NOT NULL AND
      (attendance.check_in IS NULL OR excluded.check_in < attendance.check_in)
      THEN excluded.deadline ELSE attendance.deadline END,
    checkout_rule = CASE WHEN excluded.check_out IS NOT NULL AND
      (attendance.check_out IS NULL OR excluded.check_out > attendance.check_out)
      THEN excluded.checkout_rule ELSE attendance.checkout_rule END,
    check_in = CASE WHEN excluded.check_in IS NOT NULL AND
      (attendance.check_in IS NULL OR excluded.check_in < attendance.check_in)
      THEN excluded.check_in ELSE attendance.check_in END,
    check_out = CASE WHEN excluded.check_out IS NOT NULL AND
      (attendance.check_out IS NULL OR excluded.check_out > attendance.check_out)
      THEN excluded.check_out ELSE attendance.check_out END;
END;
CREATE INDEX scans_review ON scans(school_id, flagged, date);
CREATE TABLE audit (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  date TEXT NOT NULL,
  user_id TEXT NOT NULL,
  status_before TEXT,
  notes_before TEXT,
  status_after TEXT,
  notes_after TEXT,
  changed_at INTEGER NOT NULL,
  FOREIGN KEY(school_id, member_id) REFERENCES members(school_id, id),
  FOREIGN KEY(school_id, user_id) REFERENCES users(school_id, id)
);
CREATE INDEX audit_member ON audit(school_id, member_id, date, changed_at);
