/** Where hls.js's worker is served (scripts/copy-hls-worker.mjs, D-077): demuxing and
 *  remuxing then run off the main thread. Named by the library's own version. */
export function hlsWorkerPath(version: string): string {
  return `/vendor/hls.worker.${version}.js`
}
