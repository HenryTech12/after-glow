import type { Metadata } from 'next'
import Link from 'next/link'

import { Prose } from '@/components/marketing/Prose'
import { BRAND_NAME } from '@/lib/brand'

export const metadata: Metadata = { title: 'For creators' }

export default function CreatorsPage() {
  return (
    <Prose
      title="For creators"
      intro={`Bring your films to an audience that watches together. Submit through ${BRAND_NAME} Studio.`}
    >
      <h2>How it works</h2>
      <ul>
        <li>Create an account, and ask us for a creator role.</li>
        <li>
          In Studio, start a submission: title, synopsis, credits, artwork choices and your video
          file.
        </li>
        <li>
          Your file uploads straight to secure storage in parts, and resumes if your connection
          drops.
        </li>
        <li>
          We prepare a full quality ladder and automatic subtitles that you can review and correct.
        </li>
        <li>
          Submit for review. Our team checks the rights and either publishes your film or sends it
          back with a note.
        </li>
      </ul>
      <h2>What you need</h2>
      <ul>
        <li>The rights to distribute the film in the countries you choose.</li>
        <li>An MP4, MOV, MKV or WebM master, up to 50 GB.</li>
      </ul>
      <p>
        <Link href="/studio">Open Studio</Link>
      </p>
    </Prose>
  )
}
