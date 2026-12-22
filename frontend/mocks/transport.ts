// In-process mock transport: resolves a Request against the MSW handlers without a network or
// a service worker, so the same mock contract serves server components, client components and
// tests alike (DECISIONS D-028). Loaded lazily by lib/api/client.ts only in mock mode.
import { getResponse } from 'msw'

import { errorResponse, handlers } from './handlers.ts'

export async function mockFetch(request: Request): Promise<Response> {
  let response: Response | undefined
  try {
    response = await getResponse(handlers, request)
  } catch (err) {
    // A real server answers a crash with a 500 in the error contract, so the mock does too.
    console.error('[mock api] handler failed', err)
    return errorResponse(500, 'INTERNAL_ERROR', 'Something went wrong on our side.')
  }
  return (
    response ??
    errorResponse(
      404,
      'NOT_FOUND',
      `No mock is registered for ${request.method} ${new URL(request.url).pathname}.`,
    )
  )
}
