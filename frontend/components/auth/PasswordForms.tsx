'use client'

import Link from 'next/link'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import type * as z from 'zod/mini'

import {
  AuthPanel,
  Field,
  FormMessage,
  SubmitButton,
  applyApiError,
  primaryButton,
} from '@/components/auth/forms'
import { PreviewInbox } from '@/components/auth/PreviewInbox'
import { api } from '@/lib/api/client'
import { lazyResolver } from '@/lib/auth/lazy-resolver'
import type { forgotSchema, resetSchema } from '@/lib/auth/schemas'
import { refreshSession } from '@/lib/session'

const forgotResolver = lazyResolver<z.infer<typeof forgotSchema>>((mod) => mod.forgot)
const resetResolver = lazyResolver<z.infer<typeof resetSchema>>((mod) => mod.reset)
export function ForgotPasswordForm() {
  const [sentTo, setSentTo] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<z.infer<typeof forgotSchema>>({
    resolver: forgotResolver,
    defaultValues: { email: '' },
  })

  const onSubmit = handleSubmit(async ({ email }) => {
    setMessage(null)
    try {
      await api.forgotPassword(email)
      setSentTo(email.trim().toLowerCase())
    } catch (err) {
      setMessage(applyApiError(err, setError, ['email']))
    }
  })

  if (sentTo) {
    return (
      <AuthPanel
        title="Check your inbox"
        description={
          <>
            If an account exists for <strong className="text-text">{sentTo}</strong>, a link to
            choose a new password is on its way. It works for one hour.
          </>
        }
        footer={
          <Link
            href="/login"
            className="text-text font-semibold underline-offset-4 hover:underline"
          >
            Back to sign in
          </Link>
        }
      >
        <PreviewInbox email={sentTo} />
      </AuthPanel>
    )
  }

  return (
    <AuthPanel
      title="Reset your password"
      description="Enter your account’s email and we’ll send you a link."
      footer={
        <Link href="/login" className="text-text font-semibold underline-offset-4 hover:underline">
          Back to sign in
        </Link>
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
        <SubmitButton busy={isSubmitting}>Send link</SubmitButton>
      </form>
    </AuthPanel>
  )
}

export function ResetPasswordForm({ token }: { token: string | null }) {
  const [done, setDone] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<z.infer<typeof resetSchema>>({
    resolver: resetResolver,
    defaultValues: { password: '', confirm: '' },
  })

  if (!token) {
    return (
      <AuthPanel title="That link didn’t work" description="The reset link is incomplete.">
        <Link href="/forgot" className={primaryButton}>
          Get a new link
        </Link>
      </AuthPanel>
    )
  }

  const onSubmit = handleSubmit(async ({ password }) => {
    setMessage(null)
    try {
      await api.resetPassword(token, password)
      // A reset signs out everywhere, this device included.
      const sync = await import('@/lib/account-sync')
      sync.clearDeviceLibrary()
      await refreshSession().catch(() => undefined)
      setDone(true)
    } catch (err) {
      setMessage(applyApiError(err, setError, ['password']))
    }
  })

  if (done) {
    return (
      <AuthPanel
        title="Password changed"
        description="You’re signed out on every device. Sign in with your new password."
      >
        <Link href="/login" className={primaryButton}>
          Sign in
        </Link>
      </AuthPanel>
    )
  }

  return (
    <AuthPanel title="Choose a new password">
      <form noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        {message && (
          <FormMessage>
            {message}{' '}
            <Link href="/forgot" className="font-semibold underline underline-offset-4">
              Get a new link
            </Link>
          </FormMessage>
        )}
        <Field
          label="New password"
          type="password"
          autoComplete="new-password"
          hint="At least 8 characters, with letters and a number."
          error={errors.password?.message}
          {...register('password')}
        />
        <Field
          label="Confirm new password"
          type="password"
          autoComplete="new-password"
          error={errors.confirm?.message}
          {...register('confirm')}
        />
        <SubmitButton busy={isSubmitting}>Change password</SubmitButton>
      </form>
    </AuthPanel>
  )
}
