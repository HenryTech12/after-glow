// Media URLs carry the playback token in their path (D-075): {edge}/m/{token}/titles/…, so every
// relative URL inside the HLS playlists inherits it. Heartbeats hand out the next token before
// the current one ends; requests made after that use the new one.

const TOKEN_IN_PATH = /\/m\/[^/]+\//

/** The URL with its path token replaced (unchanged when it carries none, as in mock mode). */
export function withToken(url: string, token: string): string {
  return TOKEN_IN_PATH.test(url) ? url.replace(TOKEN_IN_PATH, `/m/${token}/`) : url
}

/** The latest token, read by the stream's loader at each request. */
export interface TokenBox {
  current: string
}
