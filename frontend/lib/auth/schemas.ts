import { z } from 'zod'

// Client-side checks mirror the API's (mocks/data/accounts.ts; Increment 4 backend), so most
// mistakes are caught before a request. The API validates everything again.

export const emailField = z
  .string()
  .trim()
  .min(1, 'Enter your email address.')
  .email('Enter a valid email address.')

export const newPasswordField = z
  .string()
  .min(8, 'Use at least 8 characters.')
  .max(128, 'Use at most 128 characters.')
  .regex(/[A-Za-z]/, 'Use letters and at least one number.')
  .regex(/\d/, 'Use letters and at least one number.')

export const loginSchema = z.object({
  email: emailField,
  password: z.string().min(1, 'Enter your password.'),
})

export const signupSchema = z.object({
  display_name: z.string().trim().min(1, 'Enter your name.').max(40, 'Use up to 40 characters.'),
  email: emailField,
  password: newPasswordField,
})

export const forgotSchema = z.object({ email: emailField })

export const resetSchema = z
  .object({ password: newPasswordField, confirm: z.string() })
  .refine((v) => v.password === v.confirm, {
    path: ['confirm'],
    message: 'The passwords do not match.',
  })

export const googleSchema = z.object({
  name: z.string().trim().min(1, 'Enter a name.').max(40, 'Use up to 40 characters.'),
  email: emailField,
})

export const profileSchema = z.object({
  name: z.string().trim().min(1, 'Enter a name.').max(20, 'Use up to 20 characters.'),
})
