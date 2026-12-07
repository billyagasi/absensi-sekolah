import { useEffect, useState } from 'preact/hooks'
import { attendanceStatus, datesBetween, lateness, STATUS, wibDate, wibTime, workday, type AdminMember, type DayRecord, type Manual, type Status } from '../shared'
import { api, protectedPath } from './api'
import { ClassSelect, MemberTypeSelect, type ReportError } from './admin'
import { downloadCsv } from './tabular'

type RecapMember = Omit<AdminMember, 'card'>
type Review = { member_id: string; date: string; mode: 'in' | 'out'; occurred_at: number }
type CalendarDay = { date: string; effective: number; label: string }
interface RecapPage { members: RecapMember[]; records: DayRecord[]; days: CalendarDay[]; reviews: Review[]; next: number | null }
type Audit = { status_before: Manual | null; status_after: Manual | null; notes_after: string; username: string; changed_at: number }
interface Correction { member: RecapMember; manual: string; notes: string; date: string }
const headers = ['NISN/NIP', 'Nama', 'Tipe', 'Kelas', 'Gender']
const statusKeys = Object.keys(STATUS) as Status[]

function inSchool(member: RecapMember, date: string) {
  return member.created_on <= date && (member.inactive_on === null || member.inactive_on > date)
}

function indexPage(page: RecapPage) {
  const records = new Map(page.records.map(row => [row.member_id + '/' + row.date, row]))
  return { records, dates: new Map(page.days.map(day => [day.date, day])) }
}

function summarize(member: RecapMember, dates: string[], lookup: ReturnType<typeof indexPage>) {
  const totals: Record<Status, number> = { H: 0, T: 0, S: 0, I: 0, D: 0, A: 0 }
  let minutes = 0
  let effective = 0
  let unresolved = 0
  for (const date of dates) {
    if (!inSchool(member, date) || !(lookup.dates.get(date)?.effective ?? workday(date))) continue
    effective++
    const row = lookup.records.get(member.id + '/' + date)
    const status = row && attendanceStatus(row)
    if (status) totals[status]++
    else unresolved++
    if (row && status === 'T' && row.check_in !== null) minutes += lateness(date, row.check_in, row.deadline ?? '07:00')
  }
  const percent = effective ? ((totals.H + totals.T) / effective * 100).toFixed(1) + '%' : '—'
  return { totals, minutes, effective, unresolved, percent }
}

function warnings(row: DayRecord | undefined, reviews: Review[], memberId: string, date: string) {
  const notices = []
  if (row?.check_out != null && row.check_in === null) notices.push('Pulang tanpa masuk')
  if (row?.check_out != null && row.checkout_rule && wibTime(row.check_out).slice(0, 5) < row.checkout_rule) notices.push('Pulang awal')
  if (row?.check_out != null && row.check_in != null && row.check_out < row.check_in) notices.push('Urutan jam perlu diperiksa')
  const reviewed = reviews.filter(scan => scan.member_id === memberId && scan.date === date)
  for (const scan of reviewed) notices.push('Periksa jam ' + (scan.mode === 'in' ? 'masuk ' : 'pulang ') + wibTime(scan.occurred_at))
  return notices.join(' · ')
}

export function Recap({ classes, report }: { classes: string[]; report: ReportError }) {
  const [today] = useState(wibDate)
  const [dates, setDates] = useState({ start: today, end: today })
  const [filters, setFilters] = useState({ start: today, end: today, type: '', class_name: '' })
  const [offset, setOffset] = useState(0)
  const [version, setVersion] = useState(0)
  const [page, setPage] = useState<RecapPage | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [alpha, setAlpha] = useState<number | null>(null)
  const [change, setChange] = useState<Correction | null>(null)
  const [audit, setAudit] = useState<Audit[]>([])
  const query = new URLSearchParams(filters).toString()
  const daily = filters.start === filters.end
  const range = datesBetween(filters.start, filters.end)
  const ref = page ? indexPage(page) : null

  useEffect(() => {
    let live = true
    setPage(null)
    setAlpha(null)
    void load(offset).then(value => { if (live) setPage(value) }).catch(error => { if (live) report(error) })
    return () => { live = false }
  }, [query, offset, version])

  function load(start: number) {
    return api.get<RecapPage>(protectedPath + '/recap?' + query + '&offset=' + start)
  }

  function apply(event: SubmitEvent) {
    event.preventDefault()
    if (dates.start > dates.end || (Date.parse(dates.end) - Date.parse(dates.start)) / 86_400_000 >= 31) {
      report(new Error('Pilih rentang hingga 31 hari.'))
      return
    }
    setOffset(0)
    setFilters(value => ({ ...value, ...dates }))
  }
  function pick(start: string, end: string) {
    setDates({ start, end })
    setOffset(0)
    setFilters(value => ({ ...value, start, end }))
  }
  function group(type: string, class_name: string) {
    setOffset(0)
    setFilters(value => ({ ...value, type, class_name }))
  }

  async function mark(preview: boolean) {
    setBusy(true)
    try {
      const { count } = await api.post<{ count: number }>(protectedPath + '/admin/generate-alpha',
        { date: filters.start, type: filters.type, preview })
      if (preview) setAlpha(count)
      else {
        setNotice(count + ' anggota ditandai alpa.')
        setVersion(value => value + 1)
      }
    } catch (error) { report(error) } finally { setBusy(false) }
  }

  function edit(member: RecapMember, date: string, row?: DayRecord) {
    setChange({ member, date, notes: row?.notes ?? '', manual: row?.manual ?? '' })
    setAudit([])
    void api.get<Audit[]>(protectedPath + '/attendance/audit?' + new URLSearchParams({ member_id: member.id, date }))
      .then(setAudit).catch(report)
  }

  async function save(event: SubmitEvent) {
    event.preventDefault()
    if (!change) return
    setBusy(true)
    try {
      await api.post(protectedPath + '/attendance/manual', {
        member_id: change.member.id, date: change.date, manual: change.manual || null, notes: change.notes,
      })
      setChange(null)
      setNotice('Koreksi disimpan.')
      setVersion(value => value + 1)
    } catch (error) { report(error) } finally { setBusy(false) }
  }

  async function exportReport() {
    setBusy(true)
    try {
      const rows: (string | number)[][] = daily ?
        [[...headers, 'Tanggal WIB', 'Status', 'Masuk WIB', 'Pulang WIB', 'Menit terlambat', 'Catatan', 'Tinjauan']] :
        [[...headers, ...statusKeys.map(key => STATUS[key]), 'Menit terlambat', 'Hari efektif', 'Belum tercatat', 'Kehadiran', ...range]]
      for (let start: number | null = 0; start !== null;) {
        const data: RecapPage = await load(start)
        const look = indexPage(data)
        for (const member of data.members) {
          const identity = [member.identifier, member.name, member.type === 'student' ? 'Siswa' : 'Guru', member.class_name, member.gender]
          if (daily) {
            const row = look.records.get(member.id + '/' + filters.start)
            const status = row && attendanceStatus(row)
            rows.push([...identity, filters.start, status ? STATUS[status] : 'Belum tercatat',
              wibTime(row?.check_in ?? null), wibTime(row?.check_out ?? null),
              row?.check_in != null && status === 'T' ? lateness(filters.start, row.check_in, row.deadline ?? '07:00') : 0,
              row?.notes ?? '', warnings(row, data.reviews, member.id, filters.start)])
          } else {
            const summary = summarize(member, range, look)
            const days = range.map(date => {
              if (!inSchool(member, date) || !(look.dates.get(date)?.effective ?? workday(date))) return '—'
              const row = look.records.get(member.id + '/' + date)
              return (row && attendanceStatus(row)) || 'Belum tercatat'
            })
            rows.push([...identity, ...statusKeys.map(key => summary.totals[key]), summary.minutes, summary.effective, summary.unresolved, summary.percent, ...days])
          }
        }
        start = data.next
      }
      downloadCsv('absensi-' + filters.start + '-' + filters.end + '.csv', rows)
    } catch (error) { report(error) } finally { setBusy(false) }
  }

  const counts = page?.members.reduce((total, member) => {
    const result = summarize(member, range, ref!)
    total[member.gender]++
    total.missing += result.unresolved
    total.present += result.totals.H + result.totals.T
    return total
  }, { L: 0, P: 0, missing: 0, present: 0 })
  const holiday = daily && page && !(ref!.dates.get(filters.start)?.effective ?? workday(filters.start))

  return <section class="panel">
    <div class="section-head"><div><h2>Rekap absensi</h2><p>Jam masuk dan pulang dalam WIB.</p></div><button class="secondary" disabled={busy || !page?.members.length} onClick={() => void exportReport()}>Unduh CSV</button></div>
    <div class="actions shortcuts"><button class="quiet" onClick={() => pick(today, today)}>Hari ini</button>
      <button class="quiet" onClick={() => pick(today.slice(0, 8) + '01', today)}>Bulan ini</button></div>
    <form class="fields toolbar" onSubmit={apply}>
      <label>Dari<input type="date" required max={today} value={dates.start} onInput={e => setDates({ ...dates, start: e.currentTarget.value })} /></label>
      <label>Sampai<input type="date" required max={today} value={dates.end} onInput={e => setDates({ ...dates, end: e.currentTarget.value })} /></label>
      <label>Tipe<MemberTypeSelect value={filters.type} all onChange={type => group(type, type === 'teacher' ? '' : filters.class_name)} /></label>
      <label>Kelas<ClassSelect value={filters.class_name} classes={classes} onChange={className => group(filters.type, className)} /></label>
      <button class="primary">Terapkan tanggal</button>
    </form>
    {notice && <p class="notice success" role="status">{notice}</p>}
    {page && (holiday ? <p class="notice">{ref!.dates.get(filters.start)?.label || 'Hari libur'}</p> :
      <div class="rollup" aria-label="Ringkasan halaman"><span>Ringkasan halaman</span><span>L {counts?.L} · P {counts?.P}</span>
        <span>{counts?.present} hadir / terlambat</span><span>{counts?.missing ? 'Rekap sementara · ' + counts.missing + ' belum tercatat' : 'Data hari efektif tercatat'}</span></div>)}
    {daily && !holiday && filters.class_name === '' && page && <div class="alpha-actions">
      {alpha === null ? <button class="secondary" disabled={busy || !page.members.length} onClick={() => void mark(true)}>Tandai alpa</button> :
        <><span>{alpha} anggota dapat ditandai alpa pada {filters.start} WIB. Pastikan antrean kiosk sudah masuk.</span>
          <button class="primary" disabled={busy || !alpha} onClick={() => void mark(false)}>Konfirmasi alpa</button>
          <button class="quiet" disabled={busy} onClick={() => setAlpha(null)}>Batal</button></>}
    </div>}
    {change && <form class="notice form-flow" onSubmit={save}>
      <h3>Koreksi {change.member.name}</h3>
      <div class="fields">
        <label>Tanggal<input type="date" required value={change.date} min={filters.start} max={filters.end}
          onChange={e => { const date = e.currentTarget.value; if (date) edit(change.member, date, ref?.records.get(change.member.id + '/' + date)) }} /></label>
        <label>Status<select value={change.manual} onChange={e => setChange({ ...change, manual: e.currentTarget.value })}>
          <option value="">Gunakan catatan scan</option>{(['H', 'S', 'I', 'D', 'A'] as const).map(key => <option key={key} value={key}>{STATUS[key]}</option>)}
        </select></label>
        <label>Alasan koreksi<input required maxLength={300} value={change.notes} onInput={e => setChange({ ...change, notes: e.currentTarget.value })} /></label>
      </div>
      {!!audit.length && <details><summary>Riwayat koreksi ({audit.length})</summary>
        <ul>{audit.map((entry, index) => <li key={index}>{entry.username} · {wibDate(entry.changed_at)} {wibTime(entry.changed_at)} · {entry.status_after ? STATUS[entry.status_after] : 'Kembali ke scan'} · {entry.notes_after}</li>)}</ul>
      </details>}
      <div class="actions"><button class="primary" disabled={busy}>Simpan koreksi</button><button class="quiet" type="button" onClick={() => setChange(null)}>Batal</button></div>
    </form>}
    <div class="table-wrap" tabIndex={0} aria-label="Tabel rekap"><table>
      <thead><tr><th>Nama</th><th>Kelas / tipe</th>
        {daily ? <><th>Status</th><th>Masuk</th><th>Pulang</th><th>Catatan</th></> : <>{statusKeys.map(key => <th key={key} title={STATUS[key]}>{key}</th>)}<th>Menit terlambat</th><th>Kehadiran</th></>}
        <th>Tindakan</th></tr></thead>
      <tbody>{page?.members.map(member => {
        const row = ref!.records.get(member.id + '/' + filters.start)
        const status = row && attendanceStatus(row)
        const summary = summarize(member, range, ref!)
        const flags = warnings(row, page.reviews, member.id, filters.start)
        return <tr key={member.id}><th scope="row">{member.name}<small>{member.identifier}</small></th><td>{member.class_name || 'Guru'}</td>
          {daily ? <><td><span class={'status status-' + (status || 'missing')}>{status ? STATUS[status] : holiday ? 'Libur' : 'Belum tercatat'}</span></td>
            <td>{wibTime(row?.check_in ?? null)}</td><td>{wibTime(row?.check_out ?? null)}</td>
            <td>{[row?.notes, flags].filter(Boolean).join(' · ') || '—'}</td></> :
            <>{statusKeys.map(key => <td key={key}>{summary.totals[key]}</td>)}<td>{summary.minutes}</td><td>{summary.percent}</td></>}
          <td><button class="quiet" onClick={() => edit(member, filters.start, row)}>Koreksi</button></td>
        </tr>
      })}</tbody>
    </table>{!page?.members.length && <p class="empty" role="status">{page ? 'Tidak ada anggota untuk filter ini.' : 'Memuat rekap…'}</p>}</div>
    <div class="pager"><button class="secondary" disabled={!offset} onClick={() => setOffset(Math.max(0, offset - 50))}>Sebelumnya</button>
      <button class="secondary" disabled={page?.next == null} onClick={() => setOffset(page?.next ?? 0)}>Berikutnya</button></div>
  </section>
}
