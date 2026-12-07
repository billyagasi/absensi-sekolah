import type { PasswordHasher } from './password'
import type { Context } from 'hono'
import { HTTPException } from 'hono/http-exception'
import type { Profile } from '../shared'

export type AppEnv = {
  Bindings: { DB: D1Database; AUTH_LIMIT: RateLimit; PASSWORD_HASHER: DurableObjectNamespace<PasswordHasher> }
  Variables: { profile: Profile }
}

export type RequestContext = Context<AppEnv>
export function fail(status: 400 | 401 | 403 | 404 | 409 | 429, message: string): never {
  throw new HTTPException(status, { message })
}

export async function body<T>(c: RequestContext): Promise<T> {
  try {
    const result = await c.req.json()
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error()
    return result as T
  } catch {
    fail(400, 'Format data tidak valid.')
  }
}

export const required = (input: unknown, max: number) => {
  if (typeof input !== 'string' || !input.trim() || input.trim().length > max) fail(400, 'Periksa kolom isian.')
  return input.trim()
}

export async function digest(value: string) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function randomCode() {
  return crypto.randomUUID().replaceAll('-', '')
}
