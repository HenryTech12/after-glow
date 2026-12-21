import { Bricolage_Grotesque, Inter } from 'next/font/google'

// next/font downloads, subsets and self-hosts these at build time: no runtime requests to Google.
export const inter = Inter({
  subsets: ['latin'],
  weight: ['300', '400', '500', '600'],
  display: 'swap',
  variable: '--font-inter',
})

export const bricolage = Bricolage_Grotesque({
  subsets: ['latin'],
  weight: ['600', '800'],
  display: 'swap',
  variable: '--font-bricolage',
})
