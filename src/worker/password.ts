import { DurableObject } from 'cloudflare:workers'
import { scryptSync, timingSafeEqual } from 'node:crypto'
import { Buffer } from 'node:buffer'

const cost = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }
const version = 'scrypt-v1'

function derive(password: string, salt: string) {
  return scryptSync(password, Buffer.from(salt, 'hex'), 32, cost)
}

export class PasswordHasher extends DurableObject {
  hash(password: string) {
    const salt = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('hex')
    return version + ':' + salt + ':' + derive(password, salt).toString('hex')
  }

  verify(password: string, stored: string | null) {
    const fields = stored?.match(/^scrypt-v1:([a-f0-9]{32}):([a-f0-9]{64})$/)
    const actual = derive(password, fields?.[1] ?? '0'.repeat(32))
    if (!fields) return false
    return timingSafeEqual(actual, Buffer.from(fields[2], 'hex'))
  }
}
