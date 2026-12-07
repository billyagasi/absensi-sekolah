import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { bodyLimit } from 'hono/body-limit'
import { admin } from './admin'
import { auth, readProfile } from './auth'
import { attendance, kiosk } from './attendance'
import { fail, type AppEnv } from './http'

const app = new Hono<AppEnv>()
app.use('*', async (c, next) => {
  c.header('Cache-Control', 'private, no-store')
  c.header('X-Content-Type-Options', 'nosniff')
  if (!['GET', 'HEAD'].includes(c.req.method) && c.req.header('Origin') !== new URL(c.req.url).origin) {
    fail(403, 'Asal permintaan tidak diizinkan.')
  }
  await next()
})
app.use('*', bodyLimit({
  maxSize: 64 * 1024,
  onError: (c) => c.json({ error: 'Ukuran permintaan terlalu besar.' }, 413),
}))

app.get('/api/health', (c) => c.json({ ok: true }))
app.route('/api/auth', auth)

const protectedApi = new Hono<AppEnv>()
protectedApi.use('*', async (c, next) => {
  const profile = await readProfile(c)
  if (!profile) fail(401, 'Sesi berakhir. Silakan masuk kembali.')
  c.set('profile', profile)
  await next()
})
protectedApi.route('/', kiosk)
protectedApi.use('*', async (c, next) => {
  if (c.get('profile').role !== 'admin') fail(403, 'Hanya admin sekolah yang dapat membuka bagian ini.')
  await next()
})
protectedApi.route('/', admin)
protectedApi.route('/', attendance)
app.route('/api/protected', protectedApi)

app.notFound((c) => c.json({ error: 'Halaman API tidak ditemukan.' }, 404))
app.onError((error, c) => {
  if (error instanceof HTTPException) return c.json({ error: error.message }, error.status)
  if (/limit|quota/i.test(String(error))) return c.json({ error: 'Layanan sedang dibatasi. Coba kembali nanti.' }, 503)
  console.error('Attendance request failed', error.name)
  return c.json({ error: 'Permintaan gagal diproses. Silakan ulangi.' }, 500)
})

export { PasswordHasher } from './password'
export default app
