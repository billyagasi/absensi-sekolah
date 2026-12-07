import { useEffect, useState } from 'preact/hooks'
import { api, protectedPath } from './api'
import { ClassSelect, MemberTypeSelect, type ReportError } from './admin'
import { parseTable } from './tabular'
import type { AdminMember, MemberType } from '../shared'

const empty = { identifier: '', name: '', gender: 'L' as 'L' | 'P', type: 'student' as MemberType, class_name: '' }
type MemberInput = typeof empty
type MemberPage = { items: AdminMember[]; next: number | null }
type FormEvent = SubmitEvent

export function Members({ school, classes, report, changed }: { school: string; classes: string[]; report: ReportError; changed: () => void }) {
  const [data, setData] = useState<MemberPage | null>(null)
  const [filters, setFilters] = useState({ q: '', type: '', class_name: '', inactive: '' })
  const [offset, setOffset] = useState(0)
  const [version, setVersion] = useState(0)
  const [edit, setEdit] = useState<string | null>(null)
  const [form, setForm] = useState(empty)
  const [tab, setTab] = useState<'list' | 'form' | 'import'>('list')
  const [source, setSource] = useState('')
  const [importType, setImportType] = useState<MemberType>('student')
  const [preview, setPreview] = useState<{ item: MemberInput; error: string }[]>([])
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const [cards, setCards] = useState<{ member: AdminMember; url: string }[]>([])
  const query = new URLSearchParams(filters).toString()
  const path = protectedPath + '/members?'

  useEffect(() => {
    let live = true
    setData(null)
    const timer = window.setTimeout(() => {
      void api.get<MemberPage>(path + query + '&offset=' + offset).then(value => { if (live) setData(value) }).catch(error => { if (live) report(error) })
    }, filters.q ? 250 : 0)
    return () => { live = false; window.clearTimeout(timer) }
  }, [query, offset, version])

  function filter(name: keyof typeof filters, value: string) {
    setFilters(current => ({ ...current, [name]: value, ...(name === 'type' && value === 'teacher' ? { class_name: '' } : {}) }))
    setOffset(0)
  }
  function reload(message: string) {
    setStatus(message)
    setVersion(value => value + 1)
    changed()
  }
  async function save(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    try {
      if (edit) await api.patch(protectedPath + '/members/' + edit, form)
      else await api.post(protectedPath + '/members', { items: [form] })
      reload(edit ? 'Data anggota diperbarui.' : 'Anggota ditambahkan.')
      setTab('list')
    } catch (error) { report(error) } finally { setBusy(false) }
  }
  async function action(member: AdminMember, replace: boolean) {
    if (!window.confirm(replace ? 'Ganti kode kartu? Kartu lama tidak berlaku setelah data kiosk diperbarui.' : 'Nonaktifkan anggota ini?')) return
    setBusy(true)
    try {
      await api.patch(protectedPath + '/members/' + member.id, replace ? { replace_card: true } : { inactive: true })
      reload(replace ? 'Kode baru tersedia. Cetak kartu dan perbarui data kiosk.' : 'Anggota dinonaktifkan.')
    } catch (error) { report(error) } finally { setBusy(false) }
  }
  function checkImport() {
    try {
      const rows = parseTable(source)
      if (rows[0]?.[0]?.replace(/^\uFEFF/, '').toLowerCase().match(/^(nisn|nip|identifier|nisn\/nip)$/)) rows.shift()
      if (rows.length > 500 || !rows.length) throw new Error('Masukkan antara 1 dan 500 baris.')
      const seen = new Set<string>()
      setPreview(rows.map(([identifier = '', name = '', raw = '', class_name = '']) => {
        const gender = raw.toUpperCase() as MemberInput['gender']
        const item = { identifier, name, gender, type: importType, class_name: importType === 'student' ? class_name : '' }
        const error = seen.has(identifier) ? 'Nomor duplikat di impor' :
          !identifier || identifier.length > 40 || !name || name.length > 100 || !['L', 'P'].includes(gender) || (importType === 'student' && (!class_name || class_name.length > 50))
            ? 'Periksa kolom nomor, nama, gender, dan kelas' : ''
        seen.add(identifier)
        return { item, error }
      }))
      setStatus('')
    } catch (error) { report(error) }
  }
  async function importRows() {
    setBusy(true)
    let saved = 0
    try {
      for (let index = 0; index < preview.length; index += 50) {
        const group = preview.slice(index, index + 50)
        await api.post(protectedPath + '/members', { items: group.map(row => row.item) })
        saved += group.length
      }
      setSource('')
      setTab('list')
    } catch (error) {
      report(error)
    } finally {
      if (saved) reload(saved + ' anggota berhasil diimpor.')
      setPreview(current => current.slice(saved))
      setBusy(false)
    }
  }
  async function printCards() {
    setBusy(true)
    try {
      const members: AdminMember[] = []
      const printFilters = new URLSearchParams({ ...filters, inactive: '' }).toString()
      for (let start: number | null = 0; start !== null;) {
        const page: MemberPage = await api.get<MemberPage>(path + printFilters + '&offset=' + start)
        members.push(...page.items)
        start = page.next
      }
      if (!members.length) throw new Error('Tidak ada anggota aktif untuk dicetak.')
      const QRCode = await import('qrcode')
      const result = await Promise.all(members.map(async member => ({
        member, url: await QRCode.toDataURL(member.card, { width: 180, margin: 2, errorCorrectionLevel: 'M' }),
      })))
      setCards(result)
    } catch (error) { report(error) } finally { setBusy(false) }
  }

  if (cards.length) return <section>
    <div class="section-head no-print"><div><h2>Kartu absensi</h2><p>{cards.length} kartu · A4</p></div><div class="actions">
      <button class="secondary" onClick={() => setCards([])}>Kembali</button><button class="primary" onClick={() => window.print()}>Cetak kartu</button>
    </div></div>
    <div class="sheet">{cards.map(({ member, url }) => <article class="qr-card" key={member.id}>
      <p>{school}</p><img src={url} alt={'QR ' + member.name} width="100" height="100" /><strong>{member.name}</strong>
      <span>{member.identifier} · {member.gender} · {member.class_name || 'Guru'}</span>
    </article>)}</div>
  </section>

  return <section class="panel">
    <div class="section-head"><div><h2>Data anggota</h2><p>Kelola siswa, guru, dan kartu QR.</p></div><div class="actions">
      {tab === 'list' ? <><button class="secondary" onClick={() => setTab('import')}>Impor Excel / CSV</button>
        <button class="primary" onClick={() => { setForm(empty); setEdit(null); setTab('form') }}>Tambah anggota</button></>
        : <button class="secondary" disabled={busy} onClick={() => setTab('list')}>Kembali ke daftar</button>}
    </div></div>
    {status && <p class="notice success" role="status">{status}</p>}
    {tab === 'form' && <form class="form-flow" onSubmit={save}>
      <h3>{edit ? 'Edit anggota' : 'Anggota baru'}</h3>
      <div class="fields">
        <label>NISN/NIP<input required maxLength={40} value={form.identifier} onInput={e => setForm({ ...form, identifier: e.currentTarget.value })} /></label>
        <label>Nama lengkap<input required maxLength={100} value={form.name} onInput={e => setForm({ ...form, name: e.currentTarget.value })} /></label>
        <label>Gender<select value={form.gender} onChange={e => setForm({ ...form, gender: e.currentTarget.value as 'L' | 'P' })}><option value="L">Laki-laki</option><option value="P">Perempuan</option></select></label>
        <label>Tipe{edit ? <input value={form.type === 'student' ? 'Siswa' : 'Guru'} readOnly /> : <MemberTypeSelect value={form.type} onChange={type => setForm({ ...form, type: type as MemberType })} />}</label>
        {form.type === 'student' && <label>Kelas<input list="class-names" required maxLength={50} value={form.class_name} onInput={e => setForm({ ...form, class_name: e.currentTarget.value })} /></label>}
      </div>
      <datalist id="class-names">{classes.map(group => <option key={group} value={group} />)}</datalist>
      <button class="primary" disabled={busy}>Simpan anggota</button>
    </form>}
    {tab === 'import' && <section class="form-flow">
      <h3>Impor anggota</h3><p>Urutan kolom: NISN/NIP, nama, gender (L/P), kelas. Kelas boleh kosong untuk guru.</p>
      <div class="fields">
        <label>Tipe anggota<MemberTypeSelect value={importType} onChange={type => { setImportType(type as MemberType); setPreview([]) }} /></label>
        <label>Unggah CSV<input type="file" accept=".csv,.tsv,text/csv,text/tab-separated-values" onChange={e => {
          const file = e.currentTarget.files?.[0]
          if (file && file.size <= 300_000) void file.text().then(value => { setSource(value); setPreview([]) }).catch(report)
          else if (file) report(new Error('Ukuran CSV maksimal 300 KB.'))
        }} /></label>
      </div>
      <label>Tempel data dari Excel atau CSV<textarea rows={5} value={source} onInput={e => { setSource(e.currentTarget.value); setPreview([]) }} /></label>
      <div class="actions"><button class="secondary" disabled={busy || !source.trim()} onClick={checkImport}>Periksa data</button>
        {!!preview.length && <button class="primary" disabled={busy || preview.some(row => !!row.error)} onClick={() => void importRows()}>Impor {preview.length} anggota</button>}</div>
      {!!preview.length && <div class="table-wrap" tabIndex={0} aria-label="Pratinjau impor"><table><thead><tr><th>Nomor</th><th>Nama</th><th>Kelas</th><th>Validasi</th></tr></thead>
        <tbody>{preview.map(({ item, error }, index) => <tr key={index}><td>{item.identifier}</td><td>{item.name}</td><td>{item.class_name || '—'}</td><td>{error || 'Siap diimpor'}</td></tr>)}</tbody></table></div>}
    </section>}
    {tab === 'list' && <>
      <div class="fields toolbar">
        <label>Cari anggota<input type="search" value={filters.q} onInput={e => filter('q', e.currentTarget.value)} placeholder="Nama atau NISN/NIP" /></label>
        <label>Tipe<MemberTypeSelect value={filters.type} onChange={value => filter('type', value)} all /></label>
        <label>Kelas<ClassSelect value={filters.class_name} classes={classes} onChange={value => filter('class_name', value)} /></label>
        <label>Keanggotaan<select value={filters.inactive} onChange={e => filter('inactive', e.currentTarget.value)}><option value="">Aktif</option><option value="1">Semua</option></select></label>
        <button class="secondary" disabled={busy || !data?.items.some(item => !item.inactive_on)} onClick={() => void printCards()}>Cetak kartu QR</button>
      </div>
      <div class="table-wrap" tabIndex={0} aria-label="Daftar anggota"><table><thead><tr><th>Nama</th><th>NISN/NIP</th><th>Gender</th><th>Kelas / tipe</th><th>Status</th><th>Tindakan</th></tr></thead>
        <tbody>{data?.items.map(member => <tr key={member.id}><th scope="row">{member.name}</th><td>{member.identifier}</td><td>{member.gender}</td>
          <td>{member.class_name || 'Guru'}</td><td>{member.inactive_on ? 'Nonaktif' : 'Aktif'}</td><td><div class="actions">
            <button class="quiet" onClick={() => { setEdit(member.id); setForm(member); setTab('form') }}>Edit</button>
            {!member.inactive_on && <><button class="quiet" disabled={busy} onClick={() => void action(member, true)}>Ganti kartu</button>
              <button class="quiet danger" disabled={busy} onClick={() => void action(member, false)}>Nonaktifkan</button></>}
          </div></td></tr>)}</tbody>
      </table>{!data?.items.length && <p class="empty" role="status">{data ? 'Tidak ada anggota yang cocok.' : 'Memuat data anggota…'}</p>}</div>
      <div class="pager"><button class="secondary" disabled={!offset} onClick={() => setOffset(Math.max(0, offset - 100))}>Sebelumnya</button>
        <button class="secondary" disabled={data?.next == null} onClick={() => setOffset(data?.next ?? 0)}>Berikutnya</button></div>
    </>}
  </section>
}
