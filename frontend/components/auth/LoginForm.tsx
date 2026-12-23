'use client'

import { zodResolver } from '@hookform/resolvers/zod'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import type { z } from 'zod'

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
import { nextQuery, nextStep } from '@/lib/auth/redirect'
import { loginSchema } from '@/lib/auth/schemas'
import { adoptSession } from '@/lib/session'

type Values = z.infer<typeof loginSchema>

export function LoginForm({ next }: { next: string }) {
  const router = useRouter()
  const [message, setMessage] = useState<string | null>(null)
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<Values>({
    resolver: zodResolver(loginSchema),
    defaultValues: { email: '', password: '' },
  })

  const onSubmit = handleSubmit(async (values) => {
    setMessage(null)
    try {
      const info = await api.login(values)
      await adoptSession(info)
      router.replace(nextStep(info, next))
    } catch (err) {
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
        <SubmitButton busy={isSubmitting}>Sign in</SubmitButton>
      </form>
      <OrDivider />
      <GoogleButton next={next} />
    </AuthPanel>
  )
}
