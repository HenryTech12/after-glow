'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useState } from 'react'
import { useForm } from 'react-hook-form'
import type * as z from 'zod/mini'

import { AuthPanel, Field, FormMessage, SubmitButton, applyApiError } from '@/components/auth/forms'
import { API_MODE, LIVE_BASE, api } from '@/lib/api/client'
import { nextQuery, nextStep } from '@/lib/auth/redirect'
import { lazyResolver } from '@/lib/auth/lazy-resolver'
import type { googleSchema } from '@/lib/auth/schemas'
import { adoptSession } from '@/lib/session'

/**
 * Google sign-in. With the live API the browser goes to the API's OAuth start, which returns
 * here signed in. Mock mode has no Google, so this page stands in for its consent screen and
 * says so: it asks for the name and email Google would share.
 */

const googleResolver = lazyResolver<z.infer<typeof googleSchema>>((mod) => mod.google)
export function GoogleSignIn({ next }: { next: string }) {
  const router = useRouter()
  const [message, setMessage] = useState<string | null>(null)
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<z.infer<typeof googleSchema>>({
    resolver: googleResolver,
    defaultValues: { name: '', email: '' },
  })

  useEffect(() => {
    if (API_MODE === 'live') {
      const start = new URL('/api/v1/auth/google/start', LIVE_BASE)
      start.searchParams.set('next', next)
      window.location.replace(start)
    }
  }, [next])

  const onSubmit = handleSubmit(async (values) => {
    setMessage(null)
    try {
      const info = await api.googleMock(values)
      await adoptSession(info)
      router.replace(nextStep(info, next))
    } catch (err) {
      setMessage(applyApiError(err, setError, ['name', 'email']))
    }
  })

  if (API_MODE === 'live') {
    return (
      <AuthPanel title="Continue with Google">
        <p role="status" className="text-text-2">
          Opening Google…
        </p>
      </AuthPanel>
    )
  }

  return (
    <AuthPanel
      title="Google sign-in (preview)"
      description="This preview has no connection to Google. Enter the name and email Google would share, and you’ll be signed in as that account."
      footer={
        <Link
          href={`/login${nextQuery(next)}`}
          className="text-text font-semibold underline-offset-4 hover:underline"
        >
          Back to sign in
        </Link>
      }
    >
      <form noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        {message && <FormMessage>{message}</FormMessage>}
        <Field
          label="Name"
          autoComplete="name"
          error={errors.name?.message}
          {...register('name')}
        />
        <Field
          label="Email"
          type="email"
          autoComplete="email"
          inputMode="email"
          error={errors.email?.message}
          {...register('email')}
        />
        <SubmitButton busy={isSubmitting}>Continue</SubmitButton>
      </form>
    </AuthPanel>
  )
}
