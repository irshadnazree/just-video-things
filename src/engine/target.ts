import { BufferTarget, StreamTarget } from 'mediabunny'
import type { StreamTargetChunk } from 'mediabunny'

import { writeFile } from '../shared/lib/write-file'
import { savingOutput } from './errors'
import type { TargetSpec } from './protocol'
import { openStagedFile } from './staging'
import type { StagedFile } from './staging'

export interface TargetHandle {
  target: BufferTarget | StreamTarget
  getBuffer: () => ArrayBuffer | null
  /** Puts the finished output in place. Call once, after the conversion succeeds. */
  commit: () => Promise<void>
  close: () => Promise<void>
}

export interface MakeTargetOptions {
  /** Size of the source in bytes, used to decide whether the output fits in temporary storage. */
  sourceBytes: number
  isCancelled: () => boolean
}

function makeStagedTarget(
  handle: FileSystemFileHandle,
  staged: StagedFile,
  isCancelled: () => boolean,
): TargetHandle {
  const writable = new WritableStream<StreamTargetChunk>({
    write: (chunk) =>
      savingOutput('write temporary file', () =>
        Promise.resolve().then(() => staged.write(chunk.data, chunk.position)),
      ),
  })
  return {
    target: new StreamTarget(writable, { chunked: true }),
    getBuffer: () => null,
    commit: () =>
      savingOutput('copy to output', async () =>
        writeFile(handle, await staged.finish(), isCancelled),
      ),
    close: staged.discard,
  }
}

/**
 * Returns whether a stream supports positioned writes, as used by
 * `FileSystemWritableFileStream`.
 */
export function isSeekableStream(stream: WritableStream<Uint8Array>): boolean {
  return typeof (stream as unknown as { seek?: unknown }).seek === 'function'
}

/**
 * Creates a Mediabunny output target for either an in-memory buffer or a
 * file on disk. Files are staged in private storage and copied out on `commit`,
 * or written directly when they may not fit there.
 */
export async function makeTarget(
  spec: TargetSpec,
  options: MakeTargetOptions,
): Promise<TargetHandle> {
  if (spec.kind === 'buffer') {
    const target = new BufferTarget()
    return {
      target,
      getBuffer: () => target.buffer,
      commit: () => Promise.resolve(),
      close: () => Promise.resolve(),
    }
  }
  const staged = await openStagedFile(options.sourceBytes * 2)
  if (staged) {
    return makeStagedTarget(spec.handle, staged, options.isCancelled)
  }
  const stream: WritableStream<Uint8Array> = await savingOutput('open output', () =>
    spec.handle.createWritable(),
  )
  const seekable = isSeekableStream(stream)
  let writer: WritableStreamDefaultWriter<Uint8Array> | null = null
  let closePromise: Promise<void> | null = null
  let lastEnd = 0

  const acquireWriter = (): WritableStreamDefaultWriter<Uint8Array> => {
    if (!writer) {
      writer = stream.getWriter()
    }
    return writer
  }

  const closeUnderlying = (): Promise<void> => {
    if (!closePromise) {
      closePromise = (async () => {
        const active = acquireWriter()
        await savingOutput('finish output', () => active.close())
      })()
    }
    return closePromise
  }

  const writable = new WritableStream<StreamTargetChunk>({
    async write(chunk) {
      const active = acquireWriter()
      if (seekable) {
        // WARNING: `FileSystemWritableFileStream` accepts WriteParams; its static type is only `WritableStream<Uint8Array>`.
        await savingOutput('write output', () =>
          active.write({
            type: 'write',
            position: chunk.position,
            data: chunk.data,
          } as unknown as Uint8Array),
        )
        lastEnd = Math.max(lastEnd, chunk.position + chunk.data.byteLength)
        return
      }
      if (chunk.position < lastEnd) {
        throw new Error('Stream target does not support positioned writes.')
      }
      if (chunk.position > lastEnd) {
        await savingOutput('write output', () =>
          active.write(new Uint8Array(chunk.position - lastEnd)),
        )
      }
      await savingOutput('write output', () => active.write(chunk.data))
      lastEnd = chunk.position + chunk.data.byteLength
    },
    async close() {
      if (writer) {
        await closeUnderlying()
      }
    },
    async abort(reason) {
      if (writer) {
        await writer.abort(reason)
      }
    },
  })

  const target = new StreamTarget(writable, { chunked: true })
  return {
    target,
    getBuffer: () => null,
    commit: closeUnderlying,
    close: closeUnderlying,
  }
}
