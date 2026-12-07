import { Hono } from 'hono'
import { getCookie, setCookie, deleteCookie } from 'hono/cookie'
import { OFFLINE_MS, type Profile } from '../shared'
import { body, digest, fail, randomCode, required, type AppEnv, type RequestContext } from './http'

export const auth = new Hono<AppEnv>()
const COOKIE = 'attendance_session'
const SESSION_TTL = 12 * 3_600_000
interface Account { id: string; active: number; invite_hash: string | null; password_hash: string | null }
type Login = { school_code: string; username: string; password: string }

function profileQuery() {
  return `SELECT u.id AS user_id, u.school_id, s.code AS school_code, s.name AS school_name, u.username, u.role
    FROM users u JOIN schools s ON s.id = u.school_id`
}

function cookieSettings(c: RequestContext) {
  return { path: '/', secure: new URL(c.req.url).protocol === 'https:', httpOnly: true, sameSite: 'Strict' as const }
}

export async function readProfile(c: RequestContext) {
  const token = getCookie(c, COOKIE)
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null
  return c.env.DB.prepare(profileQuery() + ' JOIN sessions ss ON ss.user_id = u.id WHERE ss.token_hash = ? AND ss.expires > ? AND u.active = 1 AND u.deleted_at IS NULL')
    .bind(await digest(token), Date.now()).first<Profile>()
}

async function openSession(c: RequestContext, userId: string, passwordHash: string) {
  const token = randomCode() + randomCode()
  const now = Date.now()
  const [_, inserted, profiles] = await c.env.DB.batch<Profile>([
    c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND expires <= ?').bind(userId, now),
    c.env.DB.prepare(`INSERT INTO sessions
      SELECT ?, id, ? FROM users WHERE id = ? AND active = 1 AND deleted_at IS NULL AND password_hash = ?`)
      .bind(await digest(token), now + SESSION_TTL, userId, passwordHash),
    c.env.DB.prepare(profileQuery() + ' WHERE u.id = ? AND u.active = 1 AND u.deleted_at IS NULL').bind(userId),
  ])
  const profile = profiles.results[0]
  if (!inserted.meta.changes || !profile) fail(401, 'Akun tidak bisa digunakan. Hubungi admin sekolah.')
  setCookie(c, COOKIE, token, { ...cookieSettings(c), maxAge: SESSION_TTL / 1000 })
  return c.json({ profile })
}

async function credentials(c: RequestContext, data: Login) {
  const school = required(data.school_code, 24).toUpperCase()
  const username = required(data.username, 40).toLowerCase()
  if (typeof data.password !== 'string' || !data.password || data.password.length > 256) fail(400, 'Periksa isian password.')
  const ip = c.req.header('CF-Connecting-IP') ?? 'local'
  const limits = await Promise.all([
    c.env.AUTH_LIMIT.limit({ key: 'ip:' + ip }),
    c.env.AUTH_LIMIT.limit({ key: 'account:' + school + '/' + username }),
  ])
  if (limits.some(limit => !limit.success)) fail(429, 'Terlalu banyak percobaan. Coba lagi sebentar.')
  const account = await c.env.DB.prepare(`SELECT u.id, u.active, u.invite_hash, u.password_hash
    FROM users u JOIN schools s ON s.id = u.school_id WHERE s.code = ? AND u.username = ? AND u.deleted_at IS NULL`)
    .bind(school, username).first<Account>()
  const object = c.env.PASSWORD_HASHER.getByName((account?.id ?? 'unknown') + '/' + ip)
  return { account, object, password: data.password.normalize('NFC') }
}

auth.post('/login', async (c) => {
  const { account, object, password } = await credentials(c, await body<Login>(c))
  const valid = await object.verify(password, account?.password_hash ?? null)
  if (!account?.password_hash || !valid) fail(401, 'Kode sekolah, username, atau password salah.')
  if (!account.active) fail(403, 'Akun dinonaktifkan. Hubungi admin sekolah.')
  return openSession(c, account.id, account.password_hash)
})

auth.post('/activate', async (c) => {
  const data = await body<Login & { invite: string }>(c)
  const { account, object, password } = await credentials(c, data)
  if (Array.from(password).length < 15) fail(400, 'Gunakan password minimal 15 karakter. Kamu bisa memakai beberapa kata.')
  const hash = await digest(required(data.invite, 128))
  if (!account?.active || account.invite_hash !== hash) fail(401, 'Kode aktivasi tidak berlaku. Hubungi admin sekolah.')
  const passwordHash = await object.hash(password)
  const update = await c.env.DB.prepare(`UPDATE users SET password_hash = ?, invite_hash = NULL, invite_expires = NULL
    WHERE id = ? AND invite_hash = ? AND active = 1 AND deleted_at IS NULL`)
    .bind(passwordHash, account.id, hash).run()
  if (!update.meta.changes) fail(401, 'Kode aktivasi sudah tidak berlaku.')
  return openSession(c, account.id, passwordHash)
})

auth.get('/session', async (c) => {
  const profile = await readProfile(c)
  if (!profile) fail(401, 'Silakan masuk.')
  return c.json({ profile })
})

auth.post('/logout', async (c) => {
  const token = getCookie(c, COOKIE)
  if (token && /^[a-f0-9]{64}$/.test(token)) {
    await c.env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await digest(token)).run()
  }
  deleteCookie(c, COOKIE, cookieSettings(c))
  return c.json({ ok: true })
})

export const offlineUntil = () => Date.now() + OFFLINE_MS
