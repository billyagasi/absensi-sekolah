import { useEffect, useState } from 'preact/hooks'
import { DEFAULT_RULES, wibDate, type MemberType, type Role, type Rule } from '../shared'
import { api, protectedPath } from './api'
import { MemberTypeSelect, type ReportError } from './admin'

interface Calendar { date: string; effective: number; label: string }
interface Year { name: string; start_on: string; end_on: string }
interface Staff { id: string; username: string; role: Role; active: number; invite_expires: number | null }
interface Configuration { rules: Rule[]; calendar: Calendar[]; years: Year[]; users: Staff[] }

export function Settings({ report }: { report: ReportError }) {
  const [today] = useState(wibDate)
  const [config, setConfig] = useState<Configuration | null>(null)
  const [rule, setRule] = useState<Rule>({ type: 'student', effective_on: today, ...DEFAULT_RULES.student })
  const [day, setDay] = useState({ date: today, effective: false, label: '' })
  const [year, setYear] = useState({ name: '', start_on: today, end_on: '' })
  const [username, setUsername] = useState('')
  const [invitation, setInvitation] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const base = protectedPath
  const load = () => api.get<Configuration>(base + '/settings').then(setConfig).catch(report)
  useEffect(() => { void load() }, [])

  async function run(action: () => Promise<unknown>, message: string) {
    setBusy(true)
    setNotice('')
    try {
      await action()
      await load()
      setNotice(message)
    } catch (error) { report(error) } finally { setBusy(false) }
  }
  function submit(action: () => Promise<unknown>, message: string) {
    return (event: SubmitEvent) => {
      event.preventDefault()
      void run(action, message)
    }
  }

  return <section class="settings">
    {notice && <p class="notice success" role="status">{notice}</p>}
    <div class="settings-grid">
      <section class="panel">
        <h2>Jadwal absensi</h2>
        <p>Aturan berlaku mulai tanggal yang dipilih, dalam WIB.</p>
        <form class="form-flow" onSubmit={submit(() => api.put(base + '/rules', rule), 'Jadwal disimpan. Perbarui data kiosk agar jadwal baru tersedia.')}>
          <div class="fields">
            <label>Tipe<MemberTypeSelect value={rule.type} onChange={value => {
              const type = value as MemberType
              setRule({ ...rule, ...DEFAULT_RULES[type], type })
            }} /></label>
            <label>Berlaku mulai<input type="date" required min={today} value={rule.effective_on} onInput={e => setRule({ ...rule, effective_on: e.currentTarget.value })} /></label>
            <label>Batas masuk<input type="time" required value={rule.deadline} onInput={e => setRule({ ...rule, deadline: e.currentTarget.value })} /></label>
            <label>Jam pulang<input type="time" required value={rule.checkout} onInput={e => setRule({ ...rule, checkout: e.currentTarget.value })} /></label>
          </div>
          <button class="primary" disabled={busy}>Simpan jadwal</button>
        </form>
        <ul class="settings-list">{config?.rules.map(item => <li key={item.type + item.effective_on}>{item.effective_on} · {item.type === 'student' ? 'Siswa' : 'Guru'} · {item.deadline}–{item.checkout}</li>)}</ul>
      </section>

      <section class="panel">
        <h2>Kalender sekolah</h2>
        <p>Senin sampai Jumat dihitung sebagai hari efektif. Tambahkan pengecualian di sini.</p>
        <form class="form-flow" onSubmit={submit(() => api.put(base + '/calendar', day), 'Kalender diperbarui.')}>
          <div class="fields">
            <label>Tanggal<input type="date" required value={day.date} onInput={e => setDay({ ...day, date: e.currentTarget.value })} /></label>
            <label>Jenis hari<select value={String(day.effective)} onChange={e => setDay({ ...day, effective: e.currentTarget.value === 'true' })}>
              <option value="false">Libur</option><option value="true">Hari efektif</option>
            </select></label>
          </div>
          <label>Keterangan<input required maxLength={100} value={day.label} onInput={e => setDay({ ...day, label: e.currentTarget.value })} /></label>
          <button class="primary" disabled={busy}>Simpan hari</button>
        </form>
        <ul class="settings-list">{config?.calendar.map(item => <li key={item.date}>{item.date} · {item.effective ? 'Efektif' : 'Libur'} · {item.label}</li>)}</ul>
      </section>

      <section class="panel">
        <h2>Tahun ajaran</h2>
        <form class="form-flow" onSubmit={submit(() => api.put(base + '/years', year), 'Tahun ajaran disimpan.')}>
          <label>Nama tahun ajaran<input required maxLength={40} placeholder="2026/2027" value={year.name} onInput={e => setYear({ ...year, name: e.currentTarget.value })} /></label>
          <div class="fields">
            <label>Mulai<input type="date" required value={year.start_on} onInput={e => setYear({ ...year, start_on: e.currentTarget.value })} /></label>
            <label>Selesai<input type="date" required min={year.start_on} value={year.end_on} onInput={e => setYear({ ...year, end_on: e.currentTarget.value })} /></label>
          </div>
          <button class="primary" disabled={busy}>Simpan tahun ajaran</button>
        </form>
        <ul class="settings-list">{config?.years.map(item => <li key={item.start_on}>{item.name} · {item.start_on} – {item.end_on}</li>)}</ul>
      </section>

      <section class="panel">
        <h2>Akun petugas</h2>
        <p>Kode aktivasi hanya berlaku sekali dan kedaluwarsa setelah 24 jam.</p>
        <form class="form-flow" onSubmit={submit(async () => {
          const { invite } = await api.post<{ invite: string }>(base + '/users', { username })
          setInvitation(invite)
          setUsername('')
        }, 'Akun petugas dibuat.')}>
          <label>Username baru<input required minLength={3} maxLength={40} autoCapitalize="none" value={username} onInput={e => setUsername(e.currentTarget.value)} /></label>
          <button class="primary" disabled={busy}>Buat akun petugas</button>
        </form>
        {invitation && <div class="notice">
          <label>Kode aktivasi<input readOnly value={invitation} onFocus={e => e.currentTarget.select()} /></label>
          <button class="quiet" onClick={() => setInvitation('')}>Sembunyikan kode</button>
        </div>}
        <ul class="settings-list">{config?.users.map(user => <li key={user.id}>
          <span>{user.username} · {user.role === 'admin' ? 'Admin' : 'Petugas'} · {user.active ? user.invite_expires ? 'Menunggu aktivasi' : 'Aktif' : 'Nonaktif'}</span>
          {user.role === 'scanner' && <div class="actions">
            <button class="quiet" disabled={busy} onClick={() => {
              if (window.confirm('Cabut passkey lama dan buat kode aktivasi baru?')) {
                void run(async () => {
                  const { invite } = await api.post<{ invite: string }>(base + '/users/' + user.id, { action: 'reset' })
                  setInvitation(invite)
                }, 'Kode pemulihan diterbitkan.')
              }
            }}>Pulihkan</button>
            {!!user.active && <button class="quiet danger" disabled={busy} onClick={() => {
              if (window.confirm('Nonaktifkan petugas dan cabut sesi yang sedang aktif?')) {
                void run(() => api.post(base + '/users/' + user.id, { action: 'disable' }), 'Akun petugas dinonaktifkan.')
              }
            }}>Nonaktifkan</button>}
          </div>}
        </li>)}</ul>
      </section>
    </div>
  </section>
}
