import { execFile } from 'node:child_process'
import { statSync } from 'node:fs'
import os from 'node:os'

const GiB = 2 ** 30

/**
 * A computer under 28 GB (notes/queue.ts isSmallMac) drafts live answers only with a small notes model: gemma-4-E4B is
 * 4.8 GB. The 26B model that froze small Macs beside whisper-server is far over this.
 */
export const SMALL_MODEL_BYTES = 6 * GiB
/** room kept free for transcription, the call app and the rest of the computer */
export const HEADROOM_BYTES = 1.5 * GiB
/** a loaded model needs memory beyond its file (its context, the engine's buffers) */
export const LOAD_FACTOR = 1.3

/**
 * Memory the system can give without swapping. macOS: kern.memorystatus_level, the "System-wide memory free
 * percentage" of memory_pressure, which counts memory that can be reclaimed; free pages alone are always near zero.
 */
export function availableMemory(): Promise<number | undefined> {
  if (process.platform !== 'darwin') return Promise.resolve(os.freemem())
  return new Promise(resolve => {
    execFile('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_level'], { timeout: 2000 }, (error, out) => {
      const percent = Number(String(out).trim())
      resolve(error || !Number.isFinite(percent) || percent <= 0 || percent > 100 ? undefined : (percent / 100) * os.totalmem())
    })
  })
}

/** the file's size, or undefined when it can't be read */
export function fileBytes(path: string | undefined): number | undefined {
  if (!path) return undefined
  try { return statSync(path).size } catch { return undefined }
}

const gb = (bytes: number) => `${(bytes / 1e9).toFixed(1)} GB`

/** Why the notes model is too big to draft beside a recording here, or undefined when it is small enough. */
export function tooBigToDraft(modelBytes: number | undefined): string | undefined {
  if (modelBytes === undefined) return "the notes model's size could not be read"
  if (modelBytes > SMALL_MODEL_BYTES) return `the notes model (${gb(modelBytes)}) is too large to run beside transcription on a computer under 28 GB`
  return undefined
}

/**
 * Why there is no room to draft now (quotes only), or undefined when there is: loading the model needs about its size
 * and then some, plus headroom; an already loaded model needs only the headroom.
 */
export async function noRoomToDraft(o: { available: () => Promise<number | undefined>; loaded: boolean; modelBytes: number }): Promise<string | undefined> {
  const available = await o.available()
  if (available === undefined) return 'free memory could not be read'
  const need = HEADROOM_BYTES + (o.loaded ? 0 : o.modelBytes * LOAD_FACTOR)
  return available < need ? `memory is low (${gb(available)} available, ${gb(need)} needed${o.loaded ? '' : ' to load the notes model'})` : undefined
}
