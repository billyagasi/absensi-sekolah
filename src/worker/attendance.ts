import { Hono } from 'hono'
import { DAY, DEFAULT_RULES, validDate, wibDate, workday, type DayRecord, type Manual, type MemberType, type Scan } from '../shared'
import { offlineUntil } from './auth'
import { body, fail, required, type AppEnv } from './http'

export const kiosk = new Hono<AppEnv>()
export const attendance = new Hono<AppEnv>()
const isId = (value: unknown) => typeof value === 'string' && /^[\w-]{8,64}$/.test(value)
const DEFAULT_SCHEDULE = `COALESCE((SELECT effective FROM calendar c WHERE c.school_id = m.school_id AND c.date = ?),
  CAST(strftime('%w', ?) AS INTEGER) BETWEEN 1 AND 5)`

kiosk.get('/bootstrap', async (c) => {
  const { school_id, user_id } = c.get('profile')
  const cursor = c.req.query('cursor') ?? ''
  const members = await c.env.DB.prepare(`SELECT id, identifier, name, type, class_name, card FROM members
    WHERE school_id = ? AND inactive_on IS NULL AND id > ? ORDER BY id LIMIT 401`).bind(school_id, cursor).all<{id: string}>()
  const entries = members.results.slice(0, 400)
  const more = members.results.length > entries.length
  const today = wibDate()
  const rules = cursor ? [] : (await c.env.DB.prepare(`SELECT r.type, r.effective_on, r.deadline, r.checkout FROM rules r
    WHERE r.school_id = ?1 AND (r.effective_on BETWEEN ?2 AND ?3 OR r.effective_on =
      (SELECT MAX(effective_on) FROM rules WHERE school_id = r.school_id AND type = r.type AND effective_on < ?2))
    ORDER BY r.effective_on DESC`).bind(school_id, today, wibDate(offlineUntil())).all()).results
  return c.json({ members: entries, cursor: more ? entries.at(-1)?.id : null, rules, user_id, serverTime: Date.now(), offlineUntil: offlineUntil() })
})

kiosk.post('/sync', async (c) => {
  const { school_id, user_id } = c.get('profile')
  const { device_id, expected_user, events } = await body<{ device_id: string; expected_user: string; events: Scan[] }>(c)
  if (expected_user !== user_id) fail(401, 'Masuk dengan akun yang membuat antrean ini.')
  if (!isId(device_id) || !Array.isArray(events) || !events.length || events.length > 100) fail(400, 'Isi batch tidak valid.')
  const now = Date.now()
  const db = c.env.DB
  const valid: Scan[] = []
  const rejected: string[] = []
  const seen = new Set<string>()
  for (const scan of events) {
    if (!scan || typeof scan.id !== 'string' || !isId(scan.id) || seen.has(scan.id)) fail(400, 'ID pemindaian tidak valid.')
    seen.add(scan.id)
    if (!isId(scan.member_id) || !['in', 'out'].includes(scan.mode) || !Number.isSafeInteger(scan.occurred_at) ||
        scan.occurred_at < now - 31 * DAY || scan.occurred_at > now + DAY) {
      rejected.push(scan.id)
    } else {
      valid.push(scan)
    }
  }
  if (!valid.length) return c.json({ accepted: [], review: [], rejected })
  const write = db.prepare(`INSERT INTO scans
    SELECT m.school_id, ?1, m.id, ?2, ?3, ?4, ?5, ?6, ?7, ?8,
      COALESCE(r.deadline, CASE m.type WHEN 'student' THEN '${DEFAULT_RULES.student.deadline}' ELSE '${DEFAULT_RULES.teacher.deadline}' END),
      COALESCE(r.checkout, CASE m.type WHEN 'student' THEN '${DEFAULT_RULES.student.checkout}' ELSE '${DEFAULT_RULES.teacher.checkout}' END)
    FROM members m LEFT JOIN rules r ON r.school_id = m.school_id AND r.type = m.type AND r.effective_on =
      (SELECT MAX(effective_on) FROM rules WHERE school_id = m.school_id AND type = m.type AND effective_on <= ?5)
    WHERE m.school_id = ?9 AND m.id = ?10 AND m.created_on <= ?5 AND (m.inactive_on IS NULL OR m.inactive_on > ?5)
    ON CONFLICT(school_id, id) DO NOTHING RETURNING id, flagged`)
  const writes = await db.batch<{id: string; flagged: number}>(valid.map(scan => {
    const flagged = scan.occurred_at > now + 5 * 60_000 ||
      (typeof scan.clock_offset === 'number' && Math.abs(scan.clock_offset) > 5 * 60_000)
    return write.bind(scan.id, user_id, device_id, scan.mode, wibDate(scan.occurred_at), scan.occurred_at, now,
      Number(flagged), school_id, scan.member_id)
  }))
  const accepted: string[] = []
  const review: string[] = []
  const unconfirmed: string[] = []
  for (const [index, result] of writes.entries()) {
    const row = result.results[0]
    if (row) (row.flagged ? review : accepted).push(row.id)
    else unconfirmed.push(valid[index].id)
  }
  if (unconfirmed.length) {
    const previous = await db.prepare(`SELECT id, flagged FROM scans WHERE school_id = ? AND user_id = ? AND device_id = ?
      AND id IN (SELECT value FROM json_each(?))`).bind(school_id, user_id, device_id, JSON.stringify(unconfirmed)).all<{id: string; flagged: number}>()
    const indexed = new Map(previous.results.map(row => [row.id, row.flagged]))
    for (const id of unconfirmed) {
      if (!indexed.has(id)) rejected.push(id)
      else (indexed.get(id) ? review : accepted).push(id)
    }
  }
  return c.json({ accepted, review, rejected })
})

attendance.get('/recap', async (c) => {
  const { school_id } = c.get('profile')
  const start = c.req.query('start')
  const end = c.req.query('end')
  const type = c.req.query('type') || ''
  const group = c.req.query('class_name') || ''
  const offset = Number(c.req.query('offset') ?? 0)
  if (!validDate(start) || !validDate(end) || start > end || Date.parse(end) - Date.parse(start) >= 31 * DAY ||
      !['', 'student', 'teacher'].includes(type) || group.length > 50 || !Number.isSafeInteger(offset) || offset < 0) {
    fail(400, 'Pilih rentang hingga 31 hari.')
  }
  const db = c.env.DB
  const members = await db.prepare(`WITH eligible AS (SELECT m.id, m.identifier, m.name, m.type, m.gender, m.created_on, m.inactive_on,
    (SELECT class_name FROM member_classes WHERE school_id = m.school_id AND member_id = m.id AND effective_on <= ?1
      ORDER BY effective_on DESC LIMIT 1) AS class_name
    FROM members m WHERE m.school_id = ?2 AND m.created_on <= ?1 AND (m.inactive_on IS NULL OR m.inactive_on > ?3)
      AND (?4 = '' OR m.type = ?4))
    SELECT * FROM eligible WHERE (?5 = '' OR class_name = ?5) ORDER BY name, id LIMIT 51 OFFSET ?6`).bind(end, school_id, start, type, group, offset).all<{id: string}>()
  const page = members.results.slice(0, 50)
  const ids = JSON.stringify(page.map(member => member.id))
  const [records, days, reviews] = await db.batch([
    db.prepare(`SELECT member_id, date, check_in, check_out, deadline, checkout_rule, alpha, manual, notes FROM attendance
      WHERE school_id = ? AND date BETWEEN ? AND ? AND member_id IN (SELECT value FROM json_each(?))`).bind(school_id, start, end, ids),
    db.prepare('SELECT date, effective, label FROM calendar WHERE school_id = ? AND date BETWEEN ? AND ?').bind(school_id, start, end),
    db.prepare(`SELECT member_id, date, mode, occurred_at, received_at FROM scans WHERE school_id = ? AND flagged = 1
      AND date BETWEEN ? AND ? AND member_id IN (SELECT value FROM json_each(?)) ORDER BY occurred_at DESC LIMIT 100`).bind(school_id, start, end, ids),
  ])
  return c.json({ members: page, records: records.results, days: days.results, reviews: reviews.results, next: members.results.length > 50 ? offset + 50 : null })
})

attendance.get('/attendance/audit', async (c) => {
  const id = required(c.req.query('member_id'), 64)
  const date = c.req.query('date')
  if (!validDate(date)) fail(400, 'Tanggal tidak valid.')
  const result = await c.env.DB.prepare(`SELECT a.status_before, a.notes_before, a.status_after, a.notes_after, a.changed_at, u.username
    FROM audit a JOIN users u ON u.id = a.user_id AND u.school_id = a.school_id
    WHERE a.school_id = ? AND a.member_id = ? AND a.date = ? ORDER BY a.changed_at DESC LIMIT 50`)
    .bind(c.get('profile').school_id, id, date).all()
  return c.json(result.results)
})

attendance.post('/attendance/manual', async (c) => {
  const { school_id, user_id } = c.get('profile')
  const { member_id, date, manual, notes } = await body<{ member_id: string; date: string; manual: Manual | null; notes: string }>(c)
  if (!isId(member_id) || !validDate(date) || date > wibDate() ||
      (manual !== null && !['H', 'S', 'I', 'D', 'A'].includes(manual))) fail(400, 'Koreksi tidak valid.')
  const reason = required(notes, 300)
  const db = c.env.DB
  const [audit] = await db.batch([
    db.prepare(`INSERT INTO audit SELECT ?, m.school_id, m.id, ?, ?, a.manual, a.notes, ?, ?, ?
      FROM members m LEFT JOIN attendance a ON a.school_id = m.school_id AND a.member_id = m.id AND a.date = ?
      WHERE m.school_id = ? AND m.id = ? AND m.created_on <= ? AND (m.inactive_on IS NULL OR m.inactive_on > ?)`)
      .bind(crypto.randomUUID(), date, user_id, manual, reason, Date.now(), date, school_id, member_id, date, date),
    db.prepare(`INSERT INTO attendance(school_id, member_id, date, manual, notes)
      SELECT school_id, id, ?, ?, ? FROM members WHERE school_id = ? AND id = ? AND created_on <= ?
        AND (inactive_on IS NULL OR inactive_on > ?)
      ON CONFLICT(school_id, member_id, date) DO UPDATE SET manual = excluded.manual, notes = excluded.notes`)
      .bind(date, manual, manual ? reason : null, school_id, member_id, date, date),
  ])
  if (!audit.meta.changes) fail(404, 'Anggota tidak aktif pada tanggal ini.')
  return c.json({ ok: true })
})

attendance.post('/admin/generate-alpha', async (c) => {
  const { school_id } = c.get('profile')
  const { date, type = '', preview } = await body<{ date: string; type?: MemberType | ''; preview?: boolean }>(c)
  if (!validDate(date) || date > wibDate() || !['', 'student', 'teacher'].includes(type)) fail(400, 'Tanggal tidak valid.')
  const db = c.env.DB
  const day = await db.prepare('SELECT effective FROM calendar WHERE school_id = ? AND date = ?').bind(school_id, date).first<number>('effective')
  if (!(day ?? workday(date))) fail(400, 'Tanggal ini bukan hari efektif.')
  const eligible = `FROM members m WHERE m.school_id = ? AND m.created_on <= ? AND (m.inactive_on IS NULL OR m.inactive_on > ?)
    AND (? = '' OR m.type = ?) AND ${DEFAULT_SCHEDULE} AND NOT EXISTS (
      SELECT 1 FROM attendance a WHERE a.school_id = m.school_id AND a.member_id = m.id AND a.date = ?
        AND (a.check_in IS NOT NULL OR a.check_out IS NOT NULL OR a.alpha = 1 OR a.manual IS NOT NULL)
    ) AND NOT EXISTS (SELECT 1 FROM scans s WHERE s.school_id = m.school_id AND s.flagged = 1 AND s.date = ? AND s.member_id = m.id)`
  const bindings = [school_id, date, date, type, type, date, date, date, date]
  if (preview) {
    const count = await db.prepare('SELECT COUNT(*) AS total ' + eligible).bind(...bindings).first<number>('total')
    return c.json({ count })
  }
  const result = await db.prepare(`INSERT INTO attendance(school_id, member_id, date, alpha) SELECT m.school_id, m.id, ?, 1 ${eligible}
    ON CONFLICT(school_id, member_id, date) DO UPDATE SET alpha = 1`).bind(date, ...bindings).run()
  return c.json({ count: result.meta.changes })
})
