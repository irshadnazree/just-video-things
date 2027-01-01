const STAGING_DIR = 'staging'
const ABANDONED_AFTER_MS = 60 * 60 * 1000

/** A temporary file in the browser's private storage. */
export interface StagedFile {
  write: (data: Uint8Array<ArrayBuffer>, position: number) => void
  /** Ends writing and returns the contents, readable until `discard`. */
  finish: () => Promise<File>
  discard: () => Promise<void>
}

async function removeAbandoned(dir: FileSystemDirectoryHandle): Promise<void> {
  const entries = (
    dir as FileSystemDirectoryHandle & { values(): AsyncIterable<FileSystemHandle> }
  ).values()
  for await (const entry of entries) {
    if (entry.kind !== 'file') {
      continue
    }
    const { lastModified } = await entry.getFile()
    if (Date.now() - lastModified > ABANDONED_AFTER_MS) {
      await dir.removeEntry(entry.name).catch(() => undefined)
    }
  }
}

/**
 * Opens a staged file, first clearing ones abandoned by a closed tab. Returns
 * `null` when private storage is unavailable or has under `neededBytes` free.
 */
export async function openStagedFile(neededBytes: number): Promise<StagedFile | null> {
  try {
    const root = await navigator.storage.getDirectory()
    const dir = await root.getDirectoryHandle(STAGING_DIR, { create: true })
    await removeAbandoned(dir).catch(() => undefined)
    const { quota = 0, usage = 0 } = await navigator.storage.estimate()
    if (quota - usage < neededBytes) {
      return null
    }
    const name = crypto.randomUUID()
    const handle = await dir.getFileHandle(name, { create: true })
    const access = await handle.createSyncAccessHandle()
    return {
      write: (data, position) => {
        const written = access.write(data, { at: position })
        if (written !== data.byteLength) {
          throw new Error('The browser ran out of temporary storage.')
        }
      },
      finish: () => {
        access.flush()
        access.close()
        return handle.getFile()
      },
      discard: async () => {
        access.close()
        await dir.removeEntry(name).catch(() => undefined)
      },
    }
  } catch {
    return null
  }
}
