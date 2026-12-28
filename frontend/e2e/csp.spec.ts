import { expect, test } from './test'

// The policy itself (D-094). Every other spec also fails on any violation (e2e/test.ts).
test.describe('content security policy', () => {
  test('pages carry a fresh nonce, no frames and no inline scripts without the nonce', async ({
    request,
  }) => {
    const policies: string[] = []
    for (const path of ['/home', '/home', '/movies', '/']) {
      const res = await request.get(path)
      expect(res.status()).toBe(200)
      const policy = res.headers()['content-security-policy'] ?? ''
      policies.push(policy)
      expect(policy).toContain("frame-src 'none'")
      expect(policy).toContain("frame-ancestors 'none'")
      expect(policy).toContain("object-src 'none'")
      expect(policy).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/=]{22,}' 'strict-dynamic'/)
      expect(policy).not.toMatch(/script-src[^;]*'unsafe-inline'/)
      expect(policy).not.toContain('challenges.cloudflare.com')
      const nonce = /'nonce-([^']+)'/.exec(policy)?.[1]
      // Every script tag in the page carries this response's nonce.
      const html = await res.text()
      const scripts = html.match(/<script\b[^>]*>/g) ?? []
      expect(scripts.length).toBeGreaterThan(0)
      for (const tag of scripts) expect(tag).toContain(`nonce="${nonce}"`)
    }
    const nonces = policies.map((p) => /'nonce-([^']+)'/.exec(p)?.[1])
    expect(new Set(nonces).size).toBe(nonces.length)
  })

  test('only the sign-in page may frame the Turnstile human check', async ({ request }) => {
    const policy = (await request.get('/login')).headers()['content-security-policy'] ?? ''
    expect(policy).toContain('frame-src https://challenges.cloudflare.com')
    expect(policy).toMatch(/script-src [^;]*https:\/\/challenges\.cloudflare\.com/)
  })

  test('a script injected without the nonce does not run', async ({ page, cspViolations }) => {
    await page.goto('/home')
    const ran = await page.evaluate(async () => {
      const w = window as unknown as { __injected?: boolean }
      const s = document.createElement('div')
      s.innerHTML = '<img src="x" onerror="window.__injected = true">'
      document.body.append(s)
      await new Promise((r) => setTimeout(r, 300))
      return Boolean(w.__injected)
    })
    expect(ran).toBe(false)
    // This test expects exactly that violation; the fixture checks for any others.
    expect(cspViolations.some((v) => v.directive.startsWith('script-src'))).toBe(true)
    cspViolations.length = 0
  })
})
