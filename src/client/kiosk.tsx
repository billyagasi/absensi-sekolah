import { useEffect, useRef, useState } from 'preact/hooks'
import { DEFAULT_RULES, lateness, wibDate, wibTime, type Member, type Mode } from '../shared'
import { ApiError } from './api'
import { keepBrowserStorage, local, refreshDirectory, saveScan, syncQueue, type LocalProfile } from './storage'

interface Props { account: LocalProfile; onRefresh: (value: LocalProfile) => void; onLogin: () => void }
interface Feedback { title: string; detail: string; state: 'success' | 'warn' | 'error' }
interface Review { id: string; member_id: string; occurred_at: number; mode: Mode; state: 'pending' | 'rejected' | 'review' }

export default function Kiosk({ account, onRefresh, onLogin }: Props) {
  const [mode, setMode] = useState<Mode>('in')
  const [value, setValue] = useState('')
  const [matches, setMatches] = useState<Member[]>([])
  const [message, setMessage] = useState<Feedback | null>(null)
  const [camera, setCamera] = useState(false)
  const [cameraError, setCameraError] = useState('')
  const [online, setOnline] = useState(navigator.onLine)
  const [pending, setPending] = useState(0)
  const [reviews, setReviews] = useState<Review[]>([])
  const [directorySize, setDirectorySize] = useState(0)
  const [syncing, setSyncing] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [syncError, setSyncError] = useState('')
  const [needsLogin, setNeedsLogin] = useState(false)
  const [time, setTime] = useState(Date.now())
  const input = useRef<HTMLInputElement>(null)
  const sound = useRef<AudioContext | null>(null)
  const previous = useRef({ code: '', mode: '', time: 0 })
  const syncDelay = useRef(3000)
  const retryAt = useRef(0)
  const retryTimer = useRef<number | undefined>(undefined)
  const scanRef = useRef<(value: string) => void>(() => {})
  const syncingRef = useRef(false)
  const ready = !!account.offlineUntil && time - (account.clockOffset ?? 0) < account.offlineUntil

  async function updateCounts() {
    const entries = await local.outbox.toArray()
    setPending(entries.filter(row => row.state === 'pending').length)
    setReviews(entries.filter(row => row.state !== 'pending'))
    setDirectorySize(await local.members.count())
  }

  async function synchronize(force = false) {
    if (!navigator.onLine || syncingRef.current || (!force && Date.now() < retryAt.current)) return
    if (!(await local.outbox.where('state').equals('pending').count())) return
    syncingRef.current = true
    setSyncing(true)
    try {
      await syncQueue()
      setSyncError('')
      setNeedsLogin(false)
      window.clearTimeout(retryTimer.current)
      syncDelay.current = 3000
      retryAt.current = 0
    } catch (error) {
      setNeedsLogin(error instanceof ApiError && error.status === 401)
      setSyncError(error instanceof ApiError ? error.message : 'Gagal mengirim antrean. Data masih tersimpan di perangkat.')
      retryAt.current = Date.now() + syncDelay.current
      window.clearTimeout(retryTimer.current)
      if (!(error instanceof ApiError && error.status === 401)) {
        retryTimer.current = window.setTimeout(() => void synchronize(), syncDelay.current + 50)
      }
      syncDelay.current = Math.min(600_000, syncDelay.current * 2)
    } finally {
      syncingRef.current = false
      setSyncing(false)
      await updateCounts()
    }
  }

  async function refresh() {
    setRefreshing(true)
    setSyncError('')
    try {
      await keepBrowserStorage()
      const next = await refreshDirectory(account.profile)
      await import('html5-qrcode')
      if ('serviceWorker' in navigator) await navigator.serviceWorker.getRegistration()
      onRefresh(next)
      setNeedsLogin(false)
      await updateCounts()
      input.current?.focus()
    } catch (error) {
      setNeedsLogin(error instanceof ApiError && error.status === 401)
      setSyncError(error instanceof ApiError ? error.message : 'Data anggota gagal diperbarui.')
    } finally {
      setRefreshing(false)
    }
  }

  useEffect(() => {
    void updateCounts().catch(() => setSyncError('Penyimpanan browser tidak dapat dibuka.'))
    if (!account.lastRefresh && navigator.onLine) void refresh()
    void synchronize(true)
    const onOnline = () => {
      setOnline(true)
      window.clearTimeout(retryTimer.current)
      retryTimer.current = window.setTimeout(() => void synchronize(true), 600)
    }
    const onOffline = () => setOnline(false)
    const foreground = () => { if (!document.hidden) void synchronize(true) }
    const clock = window.setInterval(() => setTime(Date.now()), 1000)
    const interval = window.setInterval(() => { if (!document.hidden) void synchronize() }, 30_000)
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)
    document.addEventListener('visibilitychange', foreground)
    return () => {
      window.clearInterval(clock)
      window.clearInterval(interval)
      window.clearTimeout(retryTimer.current)
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
      document.removeEventListener('visibilitychange', foreground)
    }
  }, [account.profile.user_id])

  useEffect(() => {
    let active = true
    const search = value.trim().toLowerCase()
    if (search.length < 2) { setMatches([]); return }
    void local.members.where('name').startsWithIgnoreCase(search).limit(6).toArray().then(rows => {
      if (active) setMatches(rows)
    })
    return () => { active = false }
  }, [value])

  useEffect(() => {
    if (!camera) return
    let closed = false
    let scanner: import('html5-qrcode').Html5Qrcode | undefined
    let started = false
    async function open() {
      try {
        const { Html5Qrcode, Html5QrcodeSupportedFormats } = await import('html5-qrcode')
        if (closed) return
        scanner = new Html5Qrcode('camera-view', { formatsToSupport: [Html5QrcodeSupportedFormats.QR_CODE], verbose: false })
        await scanner.start({ facingMode: 'environment' }, { fps: 10, qrbox: { width: 220, height: 220 } }, raw => scanRef.current(raw), () => {})
        started = true
        if (closed) await scanner.stop().catch(() => {})
      } catch {
        if (!closed) setCameraError('Kamera tidak dapat diakses. Periksa izin browser atau gunakan input NISN/NIP.')
      }
    }
    void open()
    return () => { closed = true; if (scanner && started) void scanner.stop().catch(() => {}) }
  }, [camera])

  function enableSound() {
    try {
      sound.current ??= new AudioContext()
      void sound.current.resume().catch(() => {})
    } catch { /* Feedback teks tetap tersedia. */ }
  }

  function play(state: Feedback['state']) {
    const context = sound.current
    if (!context || context.state !== 'running') return
    const times = state === 'warn' ? [0, 0.14] : [0]
    for (const delay of times) {
      const tone = context.createOscillator()
      const gain = context.createGain()
      const start = context.currentTime + delay
      tone.frequency.value = state === 'error' ? 230 : 660
      gain.gain.setValueAtTime(0.045, start)
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.1)
      tone.connect(gain).connect(context.destination)
      tone.start(start)
      tone.stop(start + 0.11)
    }
  }

  async function record(raw: string, matching?: Member) {
    const code = raw.trim()
    if (!code || !ready) return
    const now = Date.now()
    if (previous.current.code === code && previous.current.mode === mode && now - previous.current.time < 2500) return
    previous.current = { code, mode, time: now }
    function feedback(value: Feedback) { setMessage(value); play(value.state) }
    try {
      const found = matching ?? await local.members.where(code.startsWith('QR-') ? 'card' : 'identifier').equals(code).first()
      if (!found) {
        feedback({ title: 'Anggota tidak ditemukan', detail: 'Periksa kartu atau nomor anggota, lalu coba lagi.', state: 'error' })
        return
      }
      const date = wibDate(now)
      const stored = await local.settings.get('rules')
      const rules = stored?.key === 'rules' ? stored.value : []
      const rule = rules.find(rule => rule.type === found.type && rule.effective_on <= date) ?? DEFAULT_RULES[found.type]
      const late = mode === 'in' ? lateness(date, now, rule.deadline) : 0
      const early = mode === 'out' && wibTime(now).slice(0, 5) < rule.checkout
      const earlier = await saveScan({ id: crypto.randomUUID(), member_id: found.id, mode, occurred_at: now, clock_offset: account.clockOffset },
        [found.id, date, mode].join('/'))
      setValue('')
      feedback({
        title: earlier ? 'Sudah tercatat' : late ? 'Terlambat' : early ? 'Pulang awal' : mode === 'in' ? 'Masuk tercatat' : 'Pulang tercatat',
        detail: [found.name, wibTime(earlier ?? now) + ' WIB', !earlier && late ? late + ' menit' : ''].filter(Boolean).join(' · '),
        state: early || late ? 'warn' : 'success',
      })
      await updateCounts()
      void synchronize()
    } catch (error) {
      feedback({ title: 'Scan gagal disimpan', detail: error instanceof Error ? error.message : 'Periksa penyimpanan browser.', state: 'error' })
    } finally {
      input.current?.focus()
    }
  }
  scanRef.current = raw => { void record(raw) }

  function submit(event: SubmitEvent) {
    event.preventDefault()
    enableSound()
    void record(value)
  }

  return <main class="kiosk workspace">
    <div class="kiosk-heading"><div><p class="eyeline">Petugas piket</p><h1>Kiosk absensi</h1></div>
      <div class="kiosk-clock"><strong>{wibTime(time)}</strong><span>{wibDate(time)} · WIB</span></div></div>
    <section class="connection" aria-label="Koneksi kiosk">
      <span class={'signal ' + (online && !syncError ? 'good' : 'warn')}>{online ? 'Online' : 'Offline'}</span>
      <span>{pending ? pending + ' menunggu sinkron' : 'Antrean kosong'}</span>
      <button type="button" class="quiet" onClick={() => void synchronize(true)} disabled={!online || syncing || !pending}>{syncing ? 'Mengirim…' : 'Sinkronkan sekarang'}</button>
    </section>
    {syncError && <div class="notice error" role="alert">{syncError} {needsLogin && <button class="quiet" onClick={onLogin}>Masuk kembali</button>}</div>}
    <div class="kiosk-grid">
      <section class="panel scan-panel">
        <div class="mode" role="group" aria-label="Mode scan">
          <button class={mode === 'in' ? 'selected' : ''} aria-pressed={mode === 'in'} onClick={() => { setMode('in'); setMessage(null); input.current?.focus() }}>Masuk</button>
          <button class={mode === 'out' ? 'selected' : ''} aria-pressed={mode === 'out'} onClick={() => { setMode('out'); setMessage(null); input.current?.focus() }}>Pulang</button>
        </div>
        <form class="scan-form" onSubmit={submit}>
          <label htmlFor="identifier">NISN/NIP atau nama</label>
          <div class="scan-input"><input id="identifier" ref={input} autoComplete="off" autoFocus value={value} disabled={!ready}
            onInput={e => setValue(e.currentTarget.value)} placeholder="Pindai kartu atau ketik nomor" /><button class="primary" disabled={!ready || !value.trim()}>Catat</button></div>
        </form>
        {matches.length > 0 && <div class="matches" aria-label="Hasil pencarian nama">{matches.map(member =>
          <button class="quiet" key={member.id} onClick={() => { enableSound(); void record(member.identifier, member) }}>{member.name} · {member.class_name || 'Guru'} · {member.identifier}</button>)}</div>}
        <button class="secondary" disabled={!ready && !camera} onClick={() => { enableSound(); setCameraError(''); setCamera(!camera) }}>{camera ? 'Tutup kamera' : 'Buka kamera QR'}</button>
        <div class="camera">{camera && <div id="camera-view" />}</div>
        {cameraError && <p class="notice warn" role="alert">{cameraError}</p>}
        <div class={'scan-result ' + (message?.state ?? '')} role="status" aria-live="polite">
          <strong>{message?.title ?? (ready ? 'Siap mencatat ' + (mode === 'in' ? 'masuk' : 'pulang') : 'Kiosk perlu disiapkan')}</strong>
          <span>{message?.detail ?? (ready ? 'Gunakan kartu atau nomor anggota.' : 'Sambungkan internet dan perbarui data anggota.')}</span>
        </div>
      </section>
      <aside class="panel kiosk-side">
        <h2>Data perangkat</h2>
        <dl><div><dt>Anggota aktif</dt><dd>{directorySize}</dd></div><div><dt>Terakhir diperbarui</dt><dd>{account.lastRefresh ? wibDate(account.lastRefresh) + ' · ' + wibTime(account.lastRefresh) : 'Belum diunduh'}</dd></div>
          <div><dt>Izin offline</dt><dd>{ready ? 'Sampai ' + wibDate(account.offlineUntil) + ' ' + wibTime(account.offlineUntil) : 'Belum siap'}</dd></div></dl>
        <button class="secondary" onClick={() => void refresh()} disabled={refreshing || !online}>{refreshing ? 'Mengunduh…' : 'Perbarui data anggota'}</button>
        {Math.abs(account.clockOffset ?? 0) > 300_000 && <p class="notice warn">Jam perangkat berbeda dari server. Sesuaikan jam lalu perbarui data.</p>}
      </aside>
    </div>
    {reviews.length > 0 && <section class="panel review-list"><h2>Antrean perlu diperiksa</h2>
      <p>Catat rincian yang dibutuhkan dan hubungi TU sebelum menghapusnya dari perangkat.</p>
      {reviews.map(row => <ReviewItem row={row} key={row.id} done={() => void updateCounts()} />)}
    </section>}
  </main>
}

function ReviewItem({ row, done }: { row: Review; done: () => void }) {
  const [name, setName] = useState(row.member_id)
  useEffect(() => { void local.members.get(row.member_id).then(member => { if (member) setName(member.name) }) }, [row.member_id])
  return <div class="review-row"><span>{name} · {wibDate(row.occurred_at)} {wibTime(row.occurred_at)} · {row.mode === 'in' ? 'Masuk' : 'Pulang'} · {row.state === 'review' ? 'Dicatat untuk tinjauan TU' : 'Ditolak server'}</span>
    <button class="secondary" onClick={() => {
      if (window.confirm('Rincian sudah ditangani oleh TU?')) void local.outbox.delete(row.id).then(done)
    }}>Tandai selesai</button></div>
}
