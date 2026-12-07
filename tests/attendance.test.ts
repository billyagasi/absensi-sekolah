import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { attendanceStatus, csvCell, lateness, wibDate, type DayRecord } from '../src/shared.ts'

test('WIB rollover and check-in deadline are independent of the device timezone', () => {
  assert.equal(wibDate(Date.parse('2026-12-06T17:00:00Z')), '2026-12-07')
  assert.equal(lateness('2026-12-07', Date.parse('2026-12-07T00:00:00Z'), '07:00'), 0)
  assert.equal(lateness('2026-12-07', Date.parse('2026-12-07T00:00:01Z'), '07:00'), 1)
})

test('status honors manual corrections and overrides automatic alpa with valid scan', () => {
  const day: DayRecord = { member_id: 'm', date: '2026-12-07', check_in: Date.parse('2026-12-07T00:01:00Z'),
    check_out: null, deadline: '07:00', checkout_rule: null, alpha: 1, manual: null, notes: null }
  assert.equal(attendanceStatus(day), 'T')
  assert.equal(attendanceStatus({ ...day, manual: 'D' }), 'D')
  assert.equal(attendanceStatus({ ...day, check_in: null }), 'A')
})

test('duplicate and out-of-order scans preserve first in, last out and corrections', () => {
  const db = new DatabaseSync(':memory:')
  try {
    db.exec(readFileSync(new URL('../migrations/0001_initial.sql', import.meta.url), 'utf8'))
    db.exec(`INSERT INTO schools VALUES ('s', 'S', 'Sekolah');
      INSERT INTO users (id, school_id, username, role) VALUES ('u', 's', 'piket', 'scanner');
      INSERT INTO members VALUES ('m','s','0001','Siswa','L','student','VII-A','QR-123','2026-12-07',NULL);
      INSERT INTO attendance (school_id, member_id, date, alpha, manual) VALUES ('s','m','2026-12-07',1,'I');`)
    const scan = db.prepare(`INSERT INTO scans VALUES ('s', ?, 'm', 'u', 'device', ?, '2026-12-07', ?, 999, ?, ?, ?)
      ON CONFLICT(school_id,id) DO NOTHING`)
    scan.run('one', 'out', 800, 0, '07:00', '14:00')
    scan.run('two', 'in', 400, 0, '07:00', '14:00')
    scan.run('three', 'in', 300, 0, '07:15', '14:00')
    scan.run('three', 'in', 200, 0, '06:00', '14:00')
    scan.run('four', 'out', 900, 0, '07:00', '15:00')
    scan.run('five', 'in', 100, 1, '06:00', '14:00')
    const row = db.prepare('SELECT check_in, check_out, deadline, checkout_rule, manual FROM attendance').get()
    assert.deepEqual({ ...row }, { check_in: 300, check_out: 900, deadline: '07:15', checkout_rule: '15:00', manual: 'I' })
    assert.throws(() => db.exec("INSERT INTO attendance(school_id,member_id,date) VALUES ('other','m','2026-12-07')"))
  } finally {
    db.close()
  }
})

test('CSV keeps quotes and neutralizes spreadsheet formulas', () => {
  assert.equal(csvCell('0012'), '"0012"')
  assert.equal(csvCell('  =SUM(1)'), '"\'  =SUM(1)"')
  assert.equal(csvCell('Nama "A"'), '"Nama ""A"""')
})

test('account deactivation revokes sessions and leaves attendance audit intact', () => {
  const db = new DatabaseSync(':memory:')
  try {
    for (const name of ['0001_initial.sql', '0002_password_accounts.sql']) {
      db.exec(readFileSync(new URL('../migrations/' + name, import.meta.url), 'utf8'))
    }
    db.exec(`INSERT INTO schools VALUES ('s', 'S', 'Sekolah');
      INSERT INTO users (id, school_id, username, role, password_hash) VALUES ('u', 's', 'piket', 'scanner', 'hash');
      INSERT INTO members VALUES ('m','s','0001','Siswa','L','student','VII-A','QR-123','2026-12-07',NULL);
      INSERT INTO scans VALUES ('s','event','m','u','device','in','2026-12-07',1,2,0,'07:00','14:00');
      INSERT INTO sessions VALUES ('token','u',100);
      UPDATE users SET active=0 WHERE id='u';
      UPDATE users SET active=1 WHERE id='u';`)
    assert.equal(db.prepare('SELECT COUNT(*) AS total FROM sessions').get()?.total, 0)
    assert.equal(db.prepare("SELECT password_hash FROM users WHERE id='u'").get()?.password_hash, 'hash')
    db.exec(`INSERT INTO sessions VALUES ('another','u',100);
      UPDATE users SET active=0, deleted_at=10, password_hash=NULL WHERE id='u';`)
    assert.equal(db.prepare('SELECT COUNT(*) AS total FROM sessions').get()?.total, 0)
    assert.equal(db.prepare('SELECT COUNT(*) AS total FROM scans').get()?.total, 1)
  } finally {
    db.close()
  }
})
