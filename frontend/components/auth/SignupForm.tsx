'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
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
} from '@/components/auth/forms'
import { api } from '@/lib/api/client'
import { nextQuery } from '@/lib/auth/redirect'
import { lazyResolver } from '@/lib/auth/lazy-resolver'
import type { signupSchema } from '@/lib/auth/schemas'
import { adoptSession } from '@/lib/session'

const signupResolver = lazyResolver<z.infer<typeof signupSchema>>((mod) => mod.signup)
type Values = z.infer<typeof signupSchema>

export function SignupForm({ next, email }: { next: string; email: string }) {
  const router = useRouter()
  const [message, setMessage] = useState<string | null>(null)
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
      const info = await api.signup(values)
      // A new account has one profile, already chosen: this device's guest list and progress
      // merge into it here (spec 8.2).
      await adoptSession(info)
      router.replace(`/verify${nextQuery(next)}`)
    } catch (err) {
      setMessage(applyApiError(err, setError, ['display_name', 'email', 'password']))
    }
  })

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
