const RETRY_DELAYS_MS: ReadonlyArray<number> = [500, 1000, 2000, 4000, 8000]
const BLOCKED_ERRORS = new Set(['NoModificationAllowedError', 'InvalidStateError'])

/** A failed file write; `cause` is the browser's error and the message names the step. */
export class WriteFileError extends Error {
  constructor(step: string, cause: unknown) {
    super(`failed to ${step}`, { cause })
    this.name = 'WriteFileError'
  }
}

function isBlocked(error: unknown): boolean {
  return (
    error instanceof WriteFileError &&
    error.cause instanceof DOMException &&
    BLOCKED_ERRORS.has(error.cause.name)
  )
}

async function writeOnce(handle: FileSystemFileHandle, data: Blob | ArrayBuffer): Promise<void> {
  let step = 'open file'
  let writable: FileSystemWritableFileStream | null = null
  try {
    writable = await handle.createWritable()
    step = 'write data'
    await writable.write(data)
    step = 'finish file'
    await writable.close()
  } catch (error) {
    await writable?.abort(error).catch(() => undefined)
    throw new WriteFileError(step, error)
  }
}

/**
 * Replaces a file's contents, starting over for up to about 15 seconds while
 * another program (a virus scanner or sync client) blocks the file.
 *
 * @throws {WriteFileError} The last failure, once retries run out or `isCancelled` returns true.
 */
export async function writeFile(
  handle: FileSystemFileHandle,
  data: Blob | ArrayBuffer,
  isCancelled: () => boolean = () => false,
): Promise<void> {
  for (const delay of RETRY_DELAYS_MS) {
    try {
      await writeOnce(handle, data)
      return
    } catch (error) {
      if (!isBlocked(error)) {
        throw error
      }
      await new Promise((resolve) => {
        setTimeout(resolve, delay)
      })
      if (isCancelled()) {
        throw error
      }
    }
  }
  await writeOnce(handle, data)
}
