import { zodResolver } from '@hookform/resolvers/zod'

import {
  changePasswordSchema,
  deleteAccountSchema,
  forgotSchema,
  googleSchema,
  loginSchema,
  profileSchema,
  resetSchema,
  signupSchema,
} from '@/lib/auth/schemas'

// Every form's validation in one module, loaded on first use by lazyResolver (D-052).

export const login = zodResolver(loginSchema)
export const signup = zodResolver(signupSchema)
export const forgot = zodResolver(forgotSchema)
export const reset = zodResolver(resetSchema)
export const google = zodResolver(googleSchema)
export const profile = zodResolver(profileSchema)
export const changePassword = zodResolver(changePasswordSchema)
export const deleteAccount = zodResolver(deleteAccountSchema)
