import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

const recover = process.argv.includes('--recover')
const args = process.argv.slice(2).filter(value => value !== '--recover')
const [target, code, name, username, output = join(homedir(), `absensi-${target}-${code ?? 'school'}-activation.txt`)] = args
if (!['local', 'staging', 'production'].includes(target) || !/^[A-Z0-9-]{3,24}$/.test(code ?? '') ||
    !name?.trim() || name.length > 100 || !/^[a-z0-9][a-z0-9._-]{2,39}$/.test(username ?? '')) {
  process.stderr.write('Pemakaian: node scripts/provision.mjs local|staging|production KODE "Nama Sekolah" username [file-kode]\n')
  process.exit(2)
}
const invite = randomBytes(24).toString('base64url')
const hash = createHash('sha256').update(invite).digest('hex')
const quoted = value => "'" + value.replaceAll("'", "''") + "'"
const school = randomUUID()
const user = randomUUID()
const temp = mkdtempSync(join(tmpdir(), 'absensi-provision-'))
const sql = join(temp, 'provision.sql')
const database = target === 'staging' ? 'absensi-sekolah-staging' : 'absensi-sekolah'
const flags = target === 'local' ? ['--local'] : ['--remote']
if (target === 'staging') flags.push('--env', 'staging')
const account = `SELECT u.id FROM users u JOIN schools s ON s.id = u.school_id
WHERE s.code = '${code}' AND u.username = '${username}' AND u.role = 'admin' AND u.active = 1 AND u.deleted_at IS NULL`

try {
  if (recover) {
    const lookup = spawnSync('node', ['node_modules/wrangler/bin/wrangler.js', 'd1', 'execute', database,
      '--command', account, '--json', ...flags], { encoding: 'utf8' })
    if (lookup.status !== 0 || !JSON.parse(lookup.stdout)[0]?.results?.length) {
      throw new Error('Admin sekolah tidak ditemukan atau database tidak dapat diakses.')
    }
  }
  writeFileSync(sql, recover ? `UPDATE users SET password_hash = NULL, invite_hash = '${hash}', invite_expires = NULL WHERE id IN (${account});\n` : `INSERT INTO schools VALUES ('${school}', '${code}', ${quoted(name.trim())})
ON CONFLICT(code) DO NOTHING;
INSERT INTO users(id, school_id, username, role, invite_hash)
SELECT '${user}', id, '${username}', 'admin', '${hash}'
FROM schools WHERE code = '${code}';\n`, { mode: 0o600 })
  writeFileSync(output, `Kode sekolah: ${code}\nUsername: ${username}\nKode aktivasi: ${invite}\nBerlaku sekali pakai untuk membuat password.\n`, { mode: 0o600, flag: 'wx' })
  const result = spawnSync('node', ['node_modules/wrangler/bin/wrangler.js', 'd1', 'execute', database, '--file', sql, ...flags], {
    stdio: 'inherit',
  })
  if (result.status !== 0) {
    rmSync(output)
    process.exitCode = result.status ?? 1
  } else {
    console.log('Kode aktivasi tersimpan di ' + output)
  }
} finally {
  rmSync(temp, { recursive: true, force: true })
}
