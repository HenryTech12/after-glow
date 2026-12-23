/** An API error the mock handlers turn into the `{error:{code, message, request_id}}` envelope. */
export class MockError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message)
  }
}
