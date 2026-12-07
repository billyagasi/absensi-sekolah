import { Hono } from 'hono'
import { DAY, validDate, wibDate, type MemberType, type Rule } from '../shared'
import { body, digest, fail, randomCode, required, type AppEnv } from './http'

export const admin = new Hono<AppEnv>()
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/
const USERNAME = /^[a-z0-9][a-z0-9._-]{2,39}$/
type MemberInput = { identifier: string; name: string; type: MemberType; gender: 'L' | 'P'; class_name: string }

function memberInput(data: MemberInput) {
  if (!data || !['student', 'teacher'].includes(data.type) || !['L', 'P'].includes(data.gender)) {
    fail(400, 'Tipe anggota atau gender tidak valid.')
  }
  const identifier = required(data.identifier, 40)
  const name = required(data.name, 100)
  const group = data.type === 'teacher' ? '' : required(data.class_name, 50)
  return { ...data, identifier, name, class_name: group }
}

admin.get('/members', async (c) => {
  const profile = c.get('profile')
  const search = (c.req.query('q') ?? '').trim().slice(0, 40)
  const type = c.req.query('type') || ''
  const group = c.req.query('class_name') || ''
  const inactive = c.req.query('inactive') === '1'
  const offset = Number(c.req.query('offset') ?? 0)
  if (!['', 'student', 'teacher'].includes(type) || group.length > 50 || !Number.isSafeInteger(offset) || offset < 0) fail(400, 'Filter tidak valid.')
  const statement = c.env.DB.prepare(`SELECT id, identifier, name, gender, type, class_name, card, created_on, inactive_on
    FROM members WHERE school_id = ? AND (? = 1 OR inactive_on IS NULL)
      AND (? = '' OR type = ?) AND (? = '' OR class_name = ?)
      AND (? = '' OR instr(lower(name), lower(?)) > 0 OR instr(lower(identifier), lower(?)) > 0)
    ORDER BY name, id LIMIT 101 OFFSET ?`)
  const rows = (await statement.bind(profile.school_id, Number(inactive), type, type, group, group, search, search, search, offset).all()).results
  return c.json({ items: rows.slice(0, 100), next: rows.length > 100 ? offset + 100 : null })
})

admin.get('/classes', async (c) => {
  const school = c.get('profile').school_id
  const result = await c.env.DB.prepare(`SELECT DISTINCT class_name FROM member_classes WHERE school_id = ? AND class_name <> '' ORDER BY class_name`)
    .bind(school).all<{class_name: string}>()
  return c.json(result.results.map(row => row.class_name))
})

admin.post('/members', async (c) => {
  const { items } = await body<{ items: MemberInput[] }>(c)
  if (!Array.isArray(items) || !items.length || items.length > 50) fail(400, 'Simpan maksimal 50 anggota setiap batch.')
  const data = items.map(memberInput)
  const db = c.env.DB
  const school = c.get('profile').school_id
  const date = wibDate()
  const byCode = await db.prepare(`SELECT identifier FROM members WHERE school_id = ? AND identifier IN (SELECT value FROM json_each(?))`)
    .bind(school, JSON.stringify(data.map(row => row.identifier))).all<{identifier: string}>()
  const seen = new Set(byCode.results.map(row => row.identifier))
  const duplicates = new Set<string>()
  for (const row of data) {
    if (seen.has(row.identifier)) duplicates.add(row.identifier)
    seen.add(row.identifier)
  }
  if (duplicates.size) fail(409, 'NISN/NIP duplikat: ' + [...duplicates].slice(0, 10).join(', ') + '.')
  const seed = db.prepare('INSERT INTO members VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)')
  const history = db.prepare('INSERT INTO member_classes VALUES (?, ?, ?, ?)')
  try {
    await db.batch(data.flatMap(row => {
      const id = crypto.randomUUID()
      return [
        seed.bind(id, school, row.identifier, row.name, row.gender, row.type, row.class_name, 'QR-' + randomCode().slice(0, 24), date),
        history.bind(school, id, date, row.class_name),
      ]
    }))
  } catch (error) {
    if (String(error).includes('UNIQUE constraint failed')) fail(409, 'Nomor anggota sudah digunakan.')
    throw error
  }
  return c.json({ count: data.length }, 201)
})

admin.patch('/members/:id', async (c) => {
  const { inactive, replace_card, ...data } = await body<Partial<MemberInput> & { inactive?: boolean; replace_card?: boolean }>(c)
  const school = c.get('profile').school_id
  const id = c.req.param('id')
  const db = c.env.DB
  const current = await db.prepare('SELECT identifier, name, type, gender, class_name, card, inactive_on FROM members WHERE school_id = ? AND id = ?')
    .bind(school, id).first<MemberInput & { card: string; inactive_on: string | null }>()
  if (!current) fail(404, 'Anggota tidak ditemukan.')
  const date = wibDate()
  const value = memberInput({ ...current, ...data, type: current.type })
  const card = replace_card ? 'QR-' + randomCode().slice(0, 24) : current.card
  const set = db.prepare(`UPDATE members SET identifier = ?, name = ?, gender = ?, class_name = ?, card = ?,
    inactive_on = CASE WHEN ? = 1 THEN COALESCE(inactive_on, ?) ELSE inactive_on END WHERE school_id = ? AND id = ?`)
    .bind(value.identifier, value.name, value.gender, value.class_name, card, Number(inactive === true), wibDate(Date.now() + DAY), school, id)
  try {
    await db.batch(value.class_name === current.class_name ? [set] : [set, db.prepare(`INSERT INTO member_classes VALUES (?, ?, ?, ?)
      ON CONFLICT(school_id, member_id, effective_on) DO UPDATE SET class_name = excluded.class_name`).bind(school, id, date, value.class_name)])
  } catch (error) {
    if (String(error).includes('UNIQUE constraint failed')) fail(409, 'Nomor anggota sudah digunakan.')
    throw error
  }
  return c.json({ ok: true })
})

admin.get('/settings', async (c) => {
  const school = c.get('profile').school_id
  const db = c.env.DB
  const [rules, calendar, years, users] = await db.batch([
    db.prepare('SELECT type, effective_on, deadline, checkout FROM rules WHERE school_id = ? ORDER BY effective_on DESC LIMIT 40').bind(school),
    db.prepare('SELECT date, effective, label FROM calendar WHERE school_id = ? ORDER BY date DESC LIMIT 100').bind(school),
    db.prepare('SELECT name, start_on, end_on FROM academic_years WHERE school_id = ? ORDER BY start_on DESC LIMIT 20').bind(school),
    db.prepare('SELECT id, username, role, active, invite_hash IS NOT NULL AS pending FROM users WHERE school_id = ? AND deleted_at IS NULL ORDER BY username LIMIT 100').bind(school),
  ])
  return c.json({ rules: rules.results, calendar: calendar.results, years: years.results, users: users.results })
})

admin.put('/rules', async (c) => {
  const { type, effective_on, deadline, checkout } = await body<Rule>(c)
  if (!['student', 'teacher'].includes(type) || !validDate(effective_on) || effective_on < wibDate() ||
      !TIME.test(deadline) || !TIME.test(checkout) || deadline > checkout) fail(400, 'Jadwal dan tanggal berlaku tidak valid.')
  const db = c.env.DB
  const school = c.get('profile').school_id
  const result = await db.prepare(`INSERT INTO rules
    SELECT ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM scans WHERE school_id = ? AND date >= ?)
    ON CONFLICT(school_id, type, effective_on) DO UPDATE SET deadline = excluded.deadline, checkout = excluded.checkout`)
    .bind(school, type, effective_on, deadline, checkout, school, effective_on).run()
  if (!result.meta.changes) fail(409, 'Sudah ada scan pada tanggal tersebut. Pilih tanggal berlaku berikutnya.')
  return c.json({ ok: true })
})

admin.put('/calendar', async (c) => {
  const { date, effective, label } = await body<{ date: string; effective: boolean; label: string }>(c)
  if (!validDate(date) || typeof effective !== 'boolean') fail(400, 'Tanggal atau jenis hari tidak valid.')
  const school = c.get('profile').school_id
  const db = c.env.DB
  if (effective) {
    await db.prepare('INSERT INTO calendar VALUES (?, ?, 1, ?) ON CONFLICT(school_id,date) DO UPDATE SET effective=1, label=excluded.label')
      .bind(school, date, required(label, 100)).run()
  } else {
    await db.batch([
      db.prepare('INSERT INTO calendar VALUES (?, ?, 0, ?) ON CONFLICT(school_id,date) DO UPDATE SET effective=0, label=excluded.label')
        .bind(school, date, required(label, 100)),
      db.prepare('UPDATE attendance SET alpha = 0 WHERE school_id = ? AND date = ? AND alpha = 1').bind(school, date),
    ])
  }
  return c.json({ ok: true })
})

admin.put('/years', async (c) => {
  const { name, start_on, end_on } = await body<{ name: string; start_on: string; end_on: string }>(c)
  if (!validDate(start_on) || !validDate(end_on) || start_on > end_on) fail(400, 'Rentang tahun ajaran tidak valid.')
  const school = c.get('profile').school_id
  const result = await c.env.DB.prepare(`INSERT INTO academic_years
    SELECT ?, ?, ?, ? WHERE NOT EXISTS (
      SELECT 1 FROM academic_years WHERE school_id = ? AND start_on <> ? AND start_on <= ? AND end_on >= ?
    ) ON CONFLICT(school_id, start_on) DO UPDATE SET name = excluded.name, end_on = excluded.end_on`)
    .bind(school, required(name, 40), start_on, end_on, school, start_on, end_on, start_on).run()
  if (!result.meta.changes) fail(409, 'Rentang bertumpang tindih dengan tahun ajaran lain.')
  return c.json({ ok: true })
})

admin.post('/users', async (c) => {
  const { username: input, role = 'scanner' } = await body<{ username: string; role?: 'admin' | 'scanner' }>(c)
  const username = required(input, 40).toLowerCase()
  if (!USERNAME.test(username) || !['admin', 'scanner'].includes(role)) fail(400, 'Periksa username dan peran akun.')
  const invite = randomCode()
  const school = c.get('profile').school_id
  const result = await c.env.DB.prepare(`INSERT INTO users (id, school_id, username, role, invite_hash)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT(school_id, username) DO NOTHING`)
    .bind(crypto.randomUUID(), school, username, role, await digest(invite)).run()
  if (!result.meta.changes) fail(409, 'Username sudah digunakan di sekolah ini.')
  return c.json({ invite }, 201)
})

admin.post('/users/:id', async (c) => {
  const { action } = await body<{ action: 'disable' | 'enable' | 'delete' | 'reset' }>(c)
  if (!['disable', 'enable', 'delete', 'reset'].includes(action)) fail(400, 'Tindakan tidak valid.')
  const id = c.req.param('id')
  const { school_id, user_id } = c.get('profile')
  if (id === user_id) fail(400, 'Minta admin lain untuk mengubah status akun Anda.')
  const updates = {
    disable: 'active = 0',
    enable: 'active = 1',
    delete: 'active = 0, deleted_at = ?, password_hash = NULL, invite_hash = NULL, invite_expires = NULL',
    reset: 'password_hash = NULL, invite_hash = ?, invite_expires = NULL',
  }
  const invite = action === 'reset' ? randomCode() : null
  const values = action === 'delete' ? [Date.now()] : invite ? [await digest(invite)] : []
  const update = await c.env.DB.prepare(`UPDATE users SET ${updates[action]}
    WHERE id = ? AND school_id = ? AND deleted_at IS NULL AND EXISTS (
      SELECT 1 FROM users actor WHERE actor.id = ? AND actor.school_id = users.school_id
        AND actor.role = 'admin' AND actor.active = 1 AND actor.deleted_at IS NULL
    )`).bind(...values, id, school_id, user_id).run()
  if (!update.meta.changes) fail(404, 'Akun tidak ditemukan atau sudah dihapus.')
  return c.json({ invite })
})
