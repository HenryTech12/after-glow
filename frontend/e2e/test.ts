// Every e2e test also checks the Content Security Policy (D-094): a page that the policy blocks
// in any way (a script without the nonce, a frame, a request to an origin the policy does not
// list) fails the test that loaded it, with the blocked directive and URL.
import { test as base } from '@playwright/test'

export * from '@playwright/test'

interface Violation {
  directive: string
  blocked: string
  page: string
}

export const test = base.extend<{ cspViolations: Violation[] }>({
  cspViolations: [
    async ({ context }, use) => {
      const found: Violation[] = []
      await context.exposeBinding('__cspViolation', ({ page }, v: Violation) => {
        found.push({ ...v, page: page.url() })
      })
      await context.addInitScript(() => {
        document.addEventListener('securitypolicyviolation', (e) => {
          const report = (window as unknown as { __cspViolation?: (v: unknown) => void })
            .__cspViolation
          report?.({ directive: e.effectiveDirective, blocked: e.blockedURI, page: '' })
        })
      })
      await use(found)
      if (found.length) {
        throw new Error(
          `Content Security Policy blocked:\n${found
            .map((v) => `  ${v.directive} ${v.blocked || '(inline)'} on ${v.page}`)
            .join('\n')}`,
        )
      }
    },
    { auto: true },
  ],
})
