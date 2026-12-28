// Stands in for the mock modules (mocks/transport, mocks/identity, mocks/realtime) in a live
// build: next.config.ts points those imports here when NEXT_PUBLIC_API_MODE=live, so no mock
// handler, seed data or msw code can ship to staging or production (D-093). Nothing calls these
// in a live build; if anything ever did, it fails loudly instead of answering with mock data.

function absent(): never {
  throw new Error('The mock API is not part of this build')
}

type Any = (...args: never[]) => never

export const mockFetch: (request: Request) => Promise<Response> = absent
export const setLiveIdentity: Any = absent
export const setLiveRoles: Any = absent
export const liveViewer: Any = absent
export const liveRoles: Any = absent
export const publish: Any = absent
export const subscribe: Any = absent
