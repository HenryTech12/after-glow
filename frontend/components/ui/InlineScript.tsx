import { headers } from 'next/headers'

/** A pre-paint inline script carrying this response's CSP nonce (proxy.ts, D-094). */
export async function InlineScript({ code }: { code: string }) {
  const nonce = (await headers()).get('x-nonce') ?? undefined
  return <script nonce={nonce} dangerouslySetInnerHTML={{ __html: code }} />
}
