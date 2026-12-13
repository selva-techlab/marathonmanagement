export const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:8787').replace(/\/$/, '')

export class ApiFailure extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message) }
}

/** JSON call to the API. Throws ApiFailure; status 0 means the network is down. */
export async function api<T>(path: string, options: { method?: string; body?: unknown; token?: string | null; cookies?: boolean; timeout?: number } = {}): Promise<T> {
  let res: Response
  try {
    res = await fetch(API_URL + path, {
      method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
      headers: {
        ...(options.body !== undefined && { 'content-type': 'application/json' }),
        ...(options.token && { authorization: `Bearer ${options.token}` }),
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      credentials: options.cookies ? 'include' : 'same-origin',
      signal: AbortSignal.timeout(options.timeout ?? 30_000),
    })
  } catch {
    throw new ApiFailure(0, 'OFFLINE', 'No connection to the server. Check the internet and try again.')
  }
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    // For a form, the first field's own message says more than "Some details are missing".
    const field = data.code === 'INVALID_REQUEST' && data.detail?.[0]?.message
    throw new ApiFailure(res.status, data.code ?? 'ERROR', field || (data.message ?? `The server replied with an error (${res.status}).`))
  }
  return data as T
}
