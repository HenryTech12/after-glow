// Server-side render and route errors go to Sentry (D-095), when NEXT_PUBLIC_SENTRY_DSN is set.
import type { Instrumentation } from 'next'

export const onRequestError: Instrumentation.onRequestError = async (err, request) => {
  if (!process.env.NEXT_PUBLIC_SENTRY_DSN) return
  const { sendServerError } = await import('@/lib/errors/reporter')
  await sendServerError(err, request.path, process.env)
}
