import { useEffect, useState } from 'preact/hooks'
import type { Profile } from '../shared'
import { api, ApiError, errorMessage, protectedPath } from './api'
import { Members } from './members'
import { Recap } from './recap'
import { Settings } from './settings'

type Tab = 'recap' | 'members' | 'settings'
export type ReportError = (error: unknown) => void

export default function Admin({ profile, onLogin }: { profile: Profile; onLogin: () => void }) {
  const [tab, setTab] = useState<Tab>('recap')
  const [error, setError] = useState('')
  const [needsLogin, setNeedsLogin] = useState(false)
  const [classes, setClasses] = useState<string[]>([])

  function report(error: unknown) {
    setError(error instanceof Error && !(error instanceof ApiError) && error.message !== 'Failed to fetch' ? error.message : errorMessage(error))
    setNeedsLogin(error instanceof ApiError && error.status === 401)
  }
  function refreshClasses() {
    void api.get<string[]>(protectedPath + '/classes').then(setClasses).catch(report)
  }
  useEffect(refreshClasses, [])
  return <main class="workspace admin">
    <div class="admin-intro no-print"><div><p class="eyeline">Tata usaha</p><h1>Panel absensi</h1></div><span>{profile.username} · Admin</span></div>
    <nav class="tabs no-print" aria-label="Panel admin">
      {([['recap', 'Rekap absensi'], ['members', 'Data anggota'], ['settings', 'Pengaturan']] as const).map(([id, label]) =>
        <button class={tab === id ? 'active' : ''} aria-current={tab === id ? 'page' : undefined} key={id} onClick={() => { setError(''); setTab(id) }}>{label}</button>)}
    </nav>
    {error && <div class="notice error no-print" role="alert">{error}
      {needsLogin ? <button class="quiet" onClick={onLogin}>Masuk kembali</button> : <button class="quiet" onClick={() => setError('')}>Tutup</button>}
    </div>}
    {tab === 'recap' && <Recap classes={classes} report={report} />}
    {tab === 'members' && <Members school={profile.school_name} classes={classes} report={report} changed={refreshClasses} />}
    {tab === 'settings' && <Settings report={report} currentUser={profile.user_id} />}
  </main>
}

export function MemberTypeSelect({ value, onChange, all = false }: { value: string; onChange: (value: string) => void; all?: boolean }) {
  return <select value={value} onChange={e => onChange(e.currentTarget.value)}>
    {all && <option value="">Semua anggota</option>}
    <option value="student">Siswa</option>
    <option value="teacher">Guru</option>
  </select>
}

export function ClassSelect({ value, classes, onChange }: { value: string; classes: string[]; onChange: (value: string) => void }) {
  return <select value={value} onChange={e => onChange(e.currentTarget.value)}>
    <option value="">Semua kelas</option>
    {classes.map(group => <option key={group}>{group}</option>)}
  </select>
}
