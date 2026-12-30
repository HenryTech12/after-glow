'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useCallback, useState } from 'react'
import { useForm } from 'react-hook-form'
import type * as z from 'zod/mini'

import {
  AuthPanel,
  Field,
  FormMessage,
  GoogleButton,
  OrDivider,
  SubmitButton,
  applyApiError,
} from '@/components/auth/forms'
import { HumanCheck } from '@/components/auth/HumanCheck'
import { ApiError, api } from '@/lib/api/client'
import { nextQuery, nextStep } from '@/lib/auth/redirect'
import { lazyResolver } from '@/lib/auth/lazy-resolver'
import type { loginSchema } from '@/lib/auth/schemas'
import { adoptSession } from '@/lib/session'

const loginResolver = lazyResolver<z.infer<typeof loginSchema>>((mod) => mod.login)
type Values = z.infer<typeof loginSchema>

const RETURN_ERRORS: Record<string, string> = {
  google: 'Google sign-in didn’t work. Try again, or use your email and password.',
  deletion_pending:
    'This account is set to be deleted. Use the link we emailed you to keep it, then sign in.',
  suspended: 'This account is suspended. Contact support if you think this is a mistake.',
}

/** After repeated failures the API asks for a human check (D-066). */
function needsCheck(err: unknown): boolean {
  if (!(err instanceof ApiError)) return false
  if (err.code === 'CHALLENGE_REQUIRED' || err.code === 'CHALLENGE_FAILED') return true
  const details = err.details as { challenge_required?: unknown } | undefined
  return details?.challenge_required === true
}

export function LoginForm({ next, error }: { next: string; error?: string }) {
  const router = useRouter()
  const [message, setMessage] = useState<string | null>((error && RETURN_ERRORS[error]) || null)
  // A Turnstile answer works once: each try after a failure gets a fresh check (a new round).
  const [check, setCheck] = useState({ needed: false, round: 0 })
  const [answer, setAnswer] = useState<string | null>(null)
  const onAnswer = useCallback((token: string | null) => setAnswer(token), [])
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<Values>({
    resolver: loginResolver,
    defaultValues: { email: '', password: '' },
  })

  const onSubmit = handleSubmit(async (values) => {
    setMessage(null)
    if (check.needed && !answer) {
      setMessage('Complete the check below, then sign in.')
      return
    }
    try {
      const info = await api.login(answer ? { ...values, challenge: answer } : values)
      await adoptSession(info)
      router.replace(nextStep(info, next))
    } catch (err) {
      if (check.needed || needsCheck(err)) {
        setAnswer(null)
        setCheck((c) => ({ needed: true, round: c.round + 1 }))
      }
      setMessage(applyApiError(err, setError, ['email', 'password']))
    }
  })

  return (
    <AuthPanel
      title="Welcome back"
      description="Sign in to pick up where you stopped and watch with friends."
      footer={
        <>
          New here?{' '}
          <Link
            href={`/signup${nextQuery(next)}`}
            className="text-text font-semibold underline-offset-4 hover:underline"
          >
            Create an account
          </Link>
        </>
      }
    >
      <form noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        {message && <FormMessage>{message}</FormMessage>}
        <Field
          label="Email"
          type="email"
          autoComplete="email"
          inputMode="email"
          error={errors.email?.message}
          {...register('email')}
        />
        <Field
          label="Password"
          type="password"
          autoComplete="current-password"
          error={errors.password?.message}
          {...register('password')}
        />
        <Link
          href="/forgot"
          className="text-text-2 hover:text-text -mt-1 self-end text-sm underline-offset-4 hover:underline"
        >
          Forgot password?
        </Link>
        {check.needed && <HumanCheck key={check.round} onToken={onAnswer} />}
        <SubmitButton busy={isSubmitting}>Sign in</SubmitButton>
      </form>
      <OrDivider />
      <GoogleButton next={next} />
    </AuthPanel>
  )
}
