export class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}

async function request<T>(path: string, method: string, body?: unknown): Promise<T> {
  const response = await fetch('/api' + path, {
    method, cache: 'no-store', credentials: 'same-origin',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const result = await response.json().catch(() => ({})) as {error?: string}
  if (!response.ok) throw new ApiError(result.error || 'Layanan sedang tidak tersedia.', response.status)
  return result as T
}

export const api = {
  get: <T,>(path: string) => request<T>(path, 'GET'),
  post: <T,>(path: string, body?: unknown) => request<T>(path, 'POST', body),
  patch: <T,>(path: string, body: unknown) => request<T>(path, 'PATCH', body),
  put: <T,>(path: string, body: unknown) => request<T>(path, 'PUT', body),
}

export const protectedPath = '/protected'
export const errorMessage = (error: unknown) => error instanceof ApiError ? error.message : 'Koneksi gagal atau perangkat tidak dapat menyimpan data.'
