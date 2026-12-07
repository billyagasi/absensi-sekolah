import Dexie, { type Table } from 'dexie'
import { type Member, type Profile, type Rule, type Scan } from '../shared'
import { api, ApiError, protectedPath } from './api'

export interface LocalProfile {
  profile: Profile
  offlineUntil: number
  lastRefresh: number
  clockOffset: number | null
}
interface Pending extends Scan { state: 'pending' | 'rejected' | 'review' }
interface LocalScan { key: string; time: number }
type Setting = { key: 'profile'; value: LocalProfile } | { key: 'device'; value: string } | { key: 'rules'; value: Rule[] }

class AttendanceDb extends Dexie {
  settings!: Table<Setting, string>
  members!: Table<Member, string>
  outbox!: Table<Pending, string>
  scans!: Table<LocalScan, string>

  constructor() {
    super('absensi-sekolah')
    this.version(1).stores({ settings: 'key', members: 'id, identifier, card, name', outbox: 'id, state', scans: 'key, time' })
  }
}

export const local = new AttendanceDb()

export async function localProfile() {
  const row = await local.settings.get('profile')
  return row?.key === 'profile' ? row.value : null
}

export async function keepProfile(profile: Profile) {
  return local.transaction('rw', local.settings, local.members, local.outbox, local.scans, async () => {
    const current = await localProfile()
    if (current && current.profile.user_id === profile.user_id && current.profile.school_id === profile.school_id) {
      const value = { ...current, profile }
      await local.settings.put({ key: 'profile', value })
      return value
    }
    if (await local.outbox.count()) throw new Error('Masuk dengan akun kiosk sebelumnya untuk menyelesaikan antrean.')
    await Promise.all([local.settings.clear(), local.members.clear(), local.scans.clear()])
    const value = { profile, offlineUntil: 0, lastRefresh: 0, clockOffset: null }
    await local.settings.bulkPut([{ key: 'profile', value }, { key: 'device', value: crypto.randomUUID() }])
    return value
  })
}

export async function clearDevice() {
  return local.transaction('rw', local.settings, local.members, local.scans, local.outbox, async () => {
    if (await local.outbox.count()) throw new Error('Selesaikan antrean kiosk sebelum keluar.')
    await Promise.all([local.settings.clear(), local.members.clear(), local.scans.clear()])
  })
}

interface Bootstrap { members: Member[]; cursor: string | null; rules: Rule[]; user_id: string; serverTime: number; offlineUntil: number }
export async function refreshDirectory(profile: Profile): Promise<LocalProfile> {
  const started = Date.now()
  const first = await api.get<Bootstrap>(protectedPath + '/bootstrap')
  if (first.user_id !== profile.user_id) throw new ApiError('Akun kiosk berubah. Silakan masuk kembali.', 401)
  const finished = Date.now()
  const members = [...first.members]
  for (let cursor = first.cursor; cursor;) {
    const page = await api.get<Bootstrap>(protectedPath + '/bootstrap?cursor=' + encodeURIComponent(cursor))
    if (page.user_id !== profile.user_id) throw new ApiError('Akun kiosk berubah. Silakan masuk kembali.', 401)
    members.push(...page.members)
    cursor = page.cursor
  }
  const value = {
    profile, lastRefresh: finished, clockOffset: Math.round((started + finished) / 2 - first.serverTime),
    offlineUntil: first.offlineUntil,
  }
  await local.transaction('rw', local.settings, local.members, local.scans, async () => {
    const current = await localProfile()
    if (current?.profile.user_id !== profile.user_id || current.profile.school_id !== profile.school_id) throw new Error('Akun kiosk berubah.')
    await local.members.clear()
    await local.members.bulkPut(members)
    await local.scans.where('time').below(Date.now() - 31 * 86_400_000).delete()
    await local.settings.bulkPut([{ key: 'profile', value }, { key: 'rules', value: first.rules }])
  })
  return value
}

export async function saveScan(scan: Scan, key: string) {
  return local.transaction('rw', local.scans, local.outbox, local.settings, async () => {
    const profile = await localProfile()
    if (!profile || !profile.offlineUntil || Date.now() - (profile.clockOffset ?? 0) >= profile.offlineUntil) {
      throw new Error('Izin offline habis. Sambungkan internet dan perbarui data kiosk.')
    }
    const earlier = await local.scans.get(key)
    if (earlier) return earlier.time
    await local.outbox.add({ ...scan, state: 'pending' })
    await local.scans.add({ key, time: scan.occurred_at })
    return null
  })
}

interface SyncResult { accepted: string[]; review: string[]; rejected: string[] }
let activeSync: Promise<void> | undefined

async function sendQueue() {
  const device = await local.settings.get('device')
  const profile = await localProfile()
  if (device?.key !== 'device' || !profile) return
  for (;;) {
    const batch = await local.outbox.where('state').equals('pending').limit(100).toArray()
    if (!batch.length) return
    const result = await api.post<SyncResult>(protectedPath + '/sync', {
      device_id: device.value,
      expected_user: profile.profile.user_id,
      events: batch.map(({ state: _state, ...scan }) => scan),
    })
    await local.transaction('rw', local.outbox, async () => {
      await local.outbox.bulkDelete(result.accepted)
      for (const id of result.rejected) await local.outbox.update(id, { state: 'rejected' })
      for (const id of result.review) await local.outbox.update(id, { state: 'review' })
    })
    if (!result.accepted.length && !result.rejected.length && !result.review.length) break
  }
}

export function syncQueue() {
  if (!activeSync) {
    const run = () => sendQueue()
    activeSync = (navigator.locks ? navigator.locks.request('absensi-sync', run) : run())
      .finally(() => { activeSync = undefined })
  }
  return activeSync
}

export function keepBrowserStorage() {
  return navigator.storage?.persist?.().catch(() => false)
}
