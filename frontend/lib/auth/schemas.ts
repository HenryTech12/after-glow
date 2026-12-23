import * as z from 'zod/mini'

// Client-side checks mirror the API's (mocks/data/accounts.ts; Increment 4 backend), so most
// mistakes are caught before a request. The API validates everything again.
// Zod Mini: the same library and checks as classic Zod, in its tree-shakable form, so the
// sign-in routes carry only the checks they use (D-052).

export const emailField = z
  .string()
  .check(
    z.trim(),
    z.minLength(1, 'Enter your email address.'),
    z.regex(z.regexes.email, 'Enter a valid email address.'),
  )

export const newPasswordField = z
  .string()
  .check(
    z.minLength(8, 'Use at least 8 characters.'),
    z.maxLength(128, 'Use at most 128 characters.'),
    z.regex(/[A-Za-z]/, 'Use letters and at least one number.'),
    z.regex(/\d/, 'Use letters and at least one number.'),
  )

/** A trimmed, required name of at most `max` characters. */
const nameField = (required: string, max: number) =>
  z
    .string()
    .check(z.trim(), z.minLength(1, required), z.maxLength(max, `Use up to ${max} characters.`))

export const loginSchema = z.object({
  email: emailField,
  password: z.string().check(z.minLength(1, 'Enter your password.')),
})

export const signupSchema = z.object({
  display_name: nameField('Enter your name.', 40),
  email: emailField,
  password: newPasswordField,
})

export const forgotSchema = z.object({ email: emailField })

export const resetSchema = z.object({ password: newPasswordField, confirm: z.string() }).check(
  z.refine((v) => v.password === v.confirm, {
    path: ['confirm'],
    error: 'The passwords do not match.',
  }),
)

export const googleSchema = z.object({
  name: nameField('Enter a name.', 40),
  email: emailField,
})

export const profileSchema = z.object({
  name: nameField('Enter a name.', 20),
})

export const changePasswordSchema = z.object({
  current: z.string().check(z.minLength(1, 'Enter your current password.')),
  password: newPasswordField,
})

/** Account deletion: the email typed back, and the password when the account has one. */
export const deleteAccountSchema = z.object({
  email: z.string().check(z.trim()),
  password: z.string(),
})
