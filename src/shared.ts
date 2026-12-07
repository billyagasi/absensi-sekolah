export const DAY = 86_400_000
export const OFFLINE_MS = 3 * DAY
const WIB = 7 * 3_600_000

export type Role = 'admin' | 'scanner'
export type MemberType = 'student' | 'teacher'
export type Manual = 'H' | 'S' | 'I' | 'D' | 'A'
export type Status = Manual | 'T'
export type Mode = 'in' | 'out'
export interface Profile { user_id: string; school_id: string; school_code: string; school_name: string; username: string; role: Role }
export interface Member { id: string; identifier: string; name: string; type: MemberType; class_name: string; card: string }
export interface AdminMember extends Member { gender: 'L' | 'P'; created_on: string; inactive_on: string | null }
export interface Rule { type: MemberType; effective_on: string; deadline: string; checkout: string }
export interface Scan { id: string; member_id: string; mode: Mode; occurred_at: number; clock_offset: number | null }
export interface DayRecord { member_id: string; date: string; check_in: number | null; check_out: number | null; deadline: string | null; checkout_rule: string | null; alpha: number; manual: Manual | null; notes: string | null }
export const STATUS: Record<Status, string> = { H: 'Hadir', T: 'Terlambat', S: 'Sakit', I: 'Izin', D: 'Dispensasi', A: 'Alpa' }
export const DEFAULT_RULES: Record<MemberType, Pick<Rule, 'deadline' | 'checkout'>> = {
  student: { deadline: '07:00', checkout: '14:00' },
  teacher: { deadline: '07:00', checkout: '15:00' },
}

export function wibDate(time = Date.now()) {
  return new Date(time + WIB).toISOString().slice(0, 10)
}

export function wibTime(time: number | null) {
  return time === null ? '—' : new Date(time + WIB).toISOString().slice(11, 19)
}

export function dateTime(date: string, time: string) {
  return Date.parse(date + 'T' + time + ':00+07:00')
}

export function validDate(date: unknown): date is string {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false
  const time = Date.parse(date)
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === date
}

export function datesBetween(start: string, end: string) {
  const dates = []
  for (let time = Date.parse(start); time <= Date.parse(end); time += DAY) {
    dates.push(new Date(time).toISOString().slice(0, 10))
  }
  return dates
}

export function workday(date: string) {
  const day = new Date(date + 'T00:00:00Z').getUTCDay()
  return day > 0 && day < 6
}

export function lateness(date: string, time: number, deadline: string) {
  return Math.max(0, Math.ceil((time - dateTime(date, deadline)) / 60_000))
}

export function attendanceStatus(value: DayRecord): Status | null {
  if (value.manual) return value.manual
  if (value.check_in !== null) return lateness(value.date, value.check_in, value.deadline ?? '07:00') ? 'T' : 'H'
  return value.alpha ? 'A' : null
}

export function csvCell(value: string | number) {
  const text = String(value)
  const prefix = typeof value === 'string' && /^(?:\s*[=+\-@＝＋－＠]|[\t\r\n])/.test(text) ? "'" : ''
  return '"' + (prefix + text).replaceAll('"', '""') + '"'
}
