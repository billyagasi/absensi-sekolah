import { render } from 'preact'
import { lazy, Suspense } from 'preact/compat'
import { useEffect, useState } from 'preact/hooks'
import type { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser'
import { api, ApiError, errorMessage } from './api'
import { clearDevice, keepProfile, local, localProfile, type LocalProfile } from './storage'
import type { Profile } from '../shared'
import './style.css'

const Admin = lazy(() => import('./admin'))
const Kiosk = lazy(() => import('./kiosk'))
const LOGIN_DATA = { school_code: '', username: '', invite: '' }

function Mark() {
  return <span class="brand"><img src="/icon.svg" width="36" height="36" alt="" /> Absensi Sekolah</span>
}

function App() {
  const [account, setAccount] = useState<LocalProfile | null>(null)
  const [loading, setLoading] = useState(true)
  const [kiosk, showKiosk] = useState(false)
  const [renew, setRenew] = useState(false)
  const [error, setError] = useState('')
  const [form, setForm] = useState(LOGIN_DATA)
  const [activate, setActivate] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let alive = true
    async function initialize() {
      try {
        const cached = await localProfile()
        if (cached && alive) {
          setAccount(cached)
          setForm({ ...LOGIN_DATA, school_code: cached.profile.school_code, username: cached.profile.username })
          if (cached.profile.role === 'admin' && !cached.lastRefresh) {
            try {
              const { profile } = await api.get<{ profile: Profile }>('/auth/session')
              await keepProfile(profile)
            } catch (error) {
              if (error instanceof ApiError && error.status === 401 && alive) setRenew(true)
            }
          }
        } else {
          const { profile } = await api.get<{ profile: Profile }>('/auth/session')
          if (alive) setAccount(await keepProfile(profile))
        }
      } catch (error) {
        if (alive && !(error instanceof ApiError)) setError('')
      } finally {
        if (alive) setLoading(false)
      }
    }
    void initialize()
    return () => { alive = false }
  }, [])

  async function login(event: SubmitEvent) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      const cached = await localProfile()
      if (cached && (cached.profile.school_code !== form.school_code.trim().toUpperCase() ||
        cached.profile.username !== form.username.trim().toLowerCase()) && await local.outbox.count()) {
        throw new Error('Masuk dengan akun kiosk sebelumnya untuk menyelesaikan antrean.')
      }
      const { startRegistration, startAuthentication } = await import('@simplewebauthn/browser')
      const registration = activate && !!form.invite.trim()
      const { flow, options } = await api.post<{
        flow: string; options: PublicKeyCredentialCreationOptionsJSON | PublicKeyCredentialRequestOptionsJSON
      }>('/auth/options', { ...form, invite: registration ? form.invite.trim() : undefined })
      const response = registration
        ? await startRegistration({ optionsJSON: options as PublicKeyCredentialCreationOptionsJSON })
        : await startAuthentication({ optionsJSON: options as PublicKeyCredentialRequestOptionsJSON })
      const { profile } = await api.post<{ profile: Profile }>('/auth/verify', { flow, response })
      try {
        setAccount(await keepProfile(profile))
      } catch (error) {
        await api.post('/auth/logout').catch(() => {})
        throw error
      }
      setRenew(false)
      setActivate(false)
      setForm({ ...LOGIN_DATA, school_code: profile.school_code, username: profile.username })
    } catch (error) {
      setError(error instanceof DOMException ? 'Passkey dibatalkan atau tidak tersedia di perangkat ini.' : error instanceof Error ? error.message : errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  async function logout() {
    setError('')
    try {
      if (await local.outbox.count()) throw new Error('Selesaikan antrean kiosk sebelum keluar.')
      await api.post('/auth/logout')
      await clearDevice()
      setAccount(null)
      setForm(LOGIN_DATA)
      setRenew(false)
      showKiosk(false)
    } catch (error) {
      setError(error instanceof Error && !(error instanceof ApiError) && navigator.onLine ? error.message : 'Sambungkan internet untuk keluar.')
    }
  }

  if (loading) return <main class="loading" aria-busy="true">Membuka absensi…</main>
  if (!account || renew) {
    return <main class="entry">
      <section class="entry-brand">
        <Mark />
        <div class="entry-title"><p>Pencatatan kehadiran</p><h1>Absensi<br />Sekolah</h1><span>Untuk petugas piket dan tata usaha</span></div>
        <span class="entry-zone">Waktu Indonesia Barat</span>
      </section>
      <section class="entry-content">
        <form class="login-form" onSubmit={login}>
          <h2>{activate ? 'Aktifkan akun' : renew ? 'Masuk kembali' : 'Masuk'}</h2>
          <p>{activate ? 'Gunakan kode aktivasi yang diberikan admin sekolah.' : 'Masuk dengan passkey di perangkat ini.'}</p>
          <label>Kode sekolah<input required maxLength={24} autoCapitalize="characters" value={form.school_code}
            onInput={e => setForm({ ...form, school_code: e.currentTarget.value })} /></label>
          <label>Username<input required maxLength={40} autoComplete="username" autoCapitalize="none" value={form.username}
            onInput={e => setForm({ ...form, username: e.currentTarget.value })} /></label>
          {activate && <label>Kode aktivasi<input required autoComplete="off" value={form.invite} onInput={e => setForm({ ...form, invite: e.currentTarget.value })} /></label>}
          {error && <p class="notice error" role="alert">{error}</p>}
          <button class="primary" disabled={busy}>{busy ? 'Memeriksa…' : activate ? 'Daftarkan passkey' : 'Masuk dengan passkey'}</button>
          <button class="quiet" type="button" disabled={busy} onClick={() => { setActivate(!activate); setError('') }}>{activate ? 'Kembali ke halaman masuk' : 'Punya kode aktivasi?'}</button>
        </form>
      </section>
    </main>
  }
  const openKiosk = account.profile.role === 'scanner' || kiosk
  return <>
    <header class="topbar no-print"><Mark /><div class="school-label">{account.profile.school_name}</div>
      <div class="top-actions">
        {account.profile.role === 'admin' && <button class="quiet" onClick={() => showKiosk(!openKiosk)}>{openKiosk ? 'Panel TU' : 'Buka kiosk'}</button>}
        <button class="quiet" onClick={logout}>Keluar</button>
      </div>
    </header>
    {error && <p class="notice error global-alert no-print" role="alert">{error}</p>}
    <Suspense fallback={<main class="loading" aria-busy="true">Memuat halaman…</main>}>
      {openKiosk ? <Kiosk account={account} onRefresh={setAccount} onLogin={() => setRenew(true)} /> : <Admin profile={account.profile} onLogin={() => setRenew(true)} />}
    </Suspense>
  </>
}

render(<App />, document.getElementById('app')!)
