import { Hono } from 'hono'
import { getCookie, setCookie, deleteCookie } from 'hono/cookie'
import {
  generateAuthenticationOptions, generateRegistrationOptions,
  verifyAuthenticationResponse, verifyRegistrationResponse,
  type AuthenticationResponseJSON, type RegistrationResponseJSON,
} from '@simplewebauthn/server'
import { OFFLINE_MS, type Profile } from '../shared'
import { body, digest, fail, randomCode, required, type AppEnv, type RequestContext } from './http'

export const auth = new Hono<AppEnv>()
const COOKIE = 'attendance_session'
const CHALLENGE_TTL = 5 * 60_000
const SESSION_TTL = 12 * 3_600_000
interface Account { id: string; invite_hash: string | null; invite_expires: number | null }
interface Credential { id: string; public_key: string; counter: number; transports: string }
interface Challenge { user_id: string; challenge: string; invite_hash: string | null }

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
  return c.env.DB.prepare(profileQuery() + ' JOIN sessions ss ON ss.user_id = u.id WHERE ss.token_hash = ? AND ss.expires > ? AND u.active = 1')
    .bind(await digest(token), Date.now()).first<Profile>()
}

async function openSession(c: RequestContext, userId: string) {
  const token = randomCode() + randomCode()
  const profile = await c.env.DB.prepare(profileQuery() + ' WHERE u.id = ? AND u.active = 1').bind(userId).first<Profile>()
  if (!profile) fail(401, 'Akun tidak aktif.')
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND expires <= ?').bind(userId, Date.now()),
    c.env.DB.prepare('INSERT INTO sessions VALUES (?, ?, ?)').bind(await digest(token), userId, Date.now() + SESSION_TTL),
  ])
  setCookie(c, COOKIE, token, { ...cookieSettings(c), maxAge: SESSION_TTL / 1000 })
  return c.json({ profile })
}

auth.use('/options', async (c, next) => {
  const key = c.req.header('CF-Connecting-IP') ?? 'local'
  if (!(await c.env.AUTH_LIMIT.limit({ key })).success) fail(429, 'Terlalu banyak percobaan. Coba lagi sebentar.')
  await next()
})

auth.post('/options', async (c) => {
  const data = await body<{ school_code: string; username: string; invite?: string }>(c)
  const schoolCode = required(data.school_code, 24).toUpperCase()
  const username = required(data.username, 40).toLowerCase()
  const invite = data.invite ? await digest(required(data.invite, 128)) : null
  const account = await c.env.DB.prepare(`SELECT u.id, u.invite_hash, u.invite_expires
    FROM users u JOIN schools s ON s.id = u.school_id
    WHERE s.code = ? AND u.username = ? AND u.active = 1`).bind(schoolCode, username).first<Account>()
  const rpID = new URL(c.req.url).hostname
  let options
  if (invite) {
    if (!account || account.invite_hash !== invite || (account.invite_expires ?? 0) <= Date.now()) {
      fail(401, 'Kode aktivasi tidak valid atau sudah kedaluwarsa.')
    }
    options = await generateRegistrationOptions({
      rpName: 'Absensi Sekolah', rpID, userName: schoolCode + '/' + username,
      userID: new TextEncoder().encode(account.id),
      attestationType: 'none',
      authenticatorSelection: { userVerification: 'required', residentKey: 'preferred' },
      supportedAlgorithmIDs: [-7],
    })
  } else {
    const credentials = account ? (await c.env.DB.prepare('SELECT id, transports FROM passkeys WHERE user_id = ?').bind(account.id).all<Credential>()).results : []
    options = await generateAuthenticationOptions({
      rpID, userVerification: 'required',
      allowCredentials: credentials.length ? credentials.map(({ id, transports }) => ({
        id, transports: JSON.parse(transports),
      })) : [{ id: randomCode() }],
    })
  }
  const flow = randomCode()
  if (account) {
    await c.env.DB.batch([
      c.env.DB.prepare('DELETE FROM challenges WHERE expires <= ?').bind(Date.now()),
      c.env.DB.prepare('INSERT INTO challenges VALUES (?, ?, ?, ?, ?, ?)').bind(
        flow, account.id, invite ? 'register' : 'login', options.challenge, invite, Date.now() + CHALLENGE_TTL,
      ),
    ])
  }
  return c.json({ flow, options })
})

auth.post('/verify', async (c) => {
  const data = await body<{ flow: string; response: AuthenticationResponseJSON | RegistrationResponseJSON }>(c)
  const flow = required(data.flow, 40)
  const now = Date.now()
  const entry = await c.env.DB.prepare('DELETE FROM challenges WHERE id = ? AND expires > ? RETURNING user_id, challenge, invite_hash')
    .bind(flow, now).first<Challenge>()
  if (!entry || !data.response?.id) fail(401, 'Sesi masuk kedaluwarsa. Silakan ulangi.')
  const { origin: expectedOrigin, hostname: expectedRPID } = new URL(c.req.url)
  const verification = { expectedOrigin, expectedRPID, expectedChallenge: entry.challenge, requireUserVerification: true }
  if (entry.invite_hash) {
    const result = await verifyRegistrationResponse({ ...verification, response: data.response as RegistrationResponseJSON }).catch(() => null)
    if (!result?.verified || !result.registrationInfo) fail(401, 'Passkey tidak bisa didaftarkan.')
    const { id, publicKey, counter, transports = [] } = result.registrationInfo.credential
    const key = btoa(String.fromCharCode(...publicKey))
    const statements = await c.env.DB.batch([
      c.env.DB.prepare(`INSERT INTO passkeys
        SELECT ?, id, ?, ?, ? FROM users WHERE id = ? AND active = 1 AND invite_hash = ? AND invite_expires > ?`)
        .bind(id, key, counter, JSON.stringify(transports), entry.user_id, entry.invite_hash, now),
      c.env.DB.prepare('UPDATE users SET invite_hash = NULL, invite_expires = NULL WHERE id = ? AND invite_hash = ? AND invite_expires > ?')
        .bind(entry.user_id, entry.invite_hash, now),
    ])
    if (!statements[0].meta.changes) fail(401, 'Kode aktivasi sudah tidak berlaku.')
  } else {
    const credential = await c.env.DB.prepare('SELECT id, public_key, counter, transports FROM passkeys WHERE id = ? AND user_id = ?')
      .bind(data.response.id, entry.user_id).first<Credential>()
    if (!credential) fail(401, 'Passkey tidak dikenal.')
    const result = await verifyAuthenticationResponse({
      ...verification, response: data.response as AuthenticationResponseJSON,
      credential: {
        id: credential.id, counter: credential.counter,
        publicKey: Uint8Array.from(atob(credential.public_key), (char) => char.charCodeAt(0)),
        transports: JSON.parse(credential.transports),
      },
    }).catch(() => null)
    if (!result?.verified) fail(401, 'Passkey tidak dapat diverifikasi.')
    const updated = await c.env.DB.prepare('UPDATE passkeys SET counter = ? WHERE id = ? AND user_id = ? AND counter = ?')
      .bind(result.authenticationInfo.newCounter, credential.id, entry.user_id, credential.counter).run()
    if (!updated.meta.changes) fail(401, 'Ulangi proses masuk.')
  }
  return openSession(c, entry.user_id)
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
