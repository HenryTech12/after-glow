'use client'

import Link from 'next/link'
import { useState } from 'react'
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
  secondaryButton,
} from '@/components/auth/forms'
import { PreviewInbox } from '@/components/auth/PreviewInbox'
import { api } from '@/lib/api/client'
import { nextQuery } from '@/lib/auth/redirect'
import { lazyResolver } from '@/lib/auth/lazy-resolver'
import type { signupSchema } from '@/lib/auth/schemas'

const signupResolver = lazyResolver<z.infer<typeof signupSchema>>((mod) => mod.signup)
type Values = z.infer<typeof signupSchema>

/** The answer is the same whether or not the address already has an account (D-066): the
 * email says what to do next. The account is created when its link is opened. */
function CheckInbox({ email, onBack }: { email: string; onBack: () => void }) {
  return (
    <AuthPanel
      title="Check your inbox"
      description={
        <>
          We sent an email to <strong className="text-text">{email}</strong>. Open the link in it to
          finish creating your account. If this address already has an account, the email tells you
          how to sign in.
        </>
      }
    >
      <p className="text-text-2 text-sm">
        The link works for 24 hours. Nothing there? Check spam, or try again in a few minutes.
      </p>
      <button type="button" onClick={onBack} className={`${secondaryButton} mt-4`}>
        Use a different email
      </button>
      <PreviewInbox email={email} />
    </AuthPanel>
  )
}

export function SignupForm({ next, email }: { next: string; email: string }) {
  const [message, setMessage] = useState<string | null>(null)
  const [sentTo, setSentTo] = useState<string | null>(null)
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<Values>({
    resolver: signupResolver,
    defaultValues: { display_name: '', email, password: '' },
  })

  const onSubmit = handleSubmit(async (values) => {
    setMessage(null)
    try {
      const accepted = await api.signup({ ...values, next })
      setSentTo(accepted.email)
    } catch (err) {
      setMessage(applyApiError(err, setError, ['display_name', 'email', 'password']))
    }
  })

  if (sentTo) return <CheckInbox email={sentTo} onBack={() => setSentTo(null)} />

  return (
    <AuthPanel
      title="Create your account"
      description="Free to join. Your watchlist and progress on this device come with you."
      footer={
        <>
          Already have an account?{' '}
          <Link
            href={`/login${nextQuery(next)}`}
            className="text-text font-semibold underline-offset-4 hover:underline"
          >
            Sign in
          </Link>
        </>
      }
    >
      <form noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        {message && <FormMessage>{message}</FormMessage>}
        <Field
          label="Your name"
          autoComplete="name"
          error={errors.display_name?.message}
          {...register('display_name')}
        />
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
          autoComplete="new-password"
          hint="At least 8 characters, with letters and a number."
          error={errors.password?.message}
          {...register('password')}
        />
        <SubmitButton busy={isSubmitting}>Create account</SubmitButton>
      </form>
      <OrDivider />
      <GoogleButton next={next} />
    </AuthPanel>
  )
}
