import { BufferTarget, StreamTarget } from 'mediabunny'
import type { StreamTargetChunk } from 'mediabunny'

import type { TargetSpec } from './protocol'

export interface TargetHandle {
  target: BufferTarget | StreamTarget
  getBuffer: () => ArrayBuffer | null
  close: () => Promise<void>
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
 * browser writable stream.
 */
export async function makeTarget(spec: TargetSpec): Promise<TargetHandle> {
  if (spec.kind === 'buffer') {
    const target = new BufferTarget()
    return {
      target,
      getBuffer: () => target.buffer,
      close: () => Promise.resolve(),
    }
  }
  const stream: WritableStream<Uint8Array> = await spec.handle.createWritable()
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
        await active.close()
      })()
    }
    return closePromise
  }

  const writable = new WritableStream<StreamTargetChunk>({
    async write(chunk) {
      const active = acquireWriter()
      if (seekable) {
        // WARNING: `FileSystemWritableFileStream` accepts WriteParams; its static type is only `WritableStream<Uint8Array>`.
        await active.write({
          type: 'write',
          position: chunk.position,
          data: chunk.data,
        } as unknown as Uint8Array)
        lastEnd = Math.max(lastEnd, chunk.position + chunk.data.byteLength)
        return
      }
      if (chunk.position < lastEnd) {
        throw new Error('Stream target does not support positioned writes.')
      }
      if (chunk.position > lastEnd) {
        await active.write(new Uint8Array(chunk.position - lastEnd))
      }
      await active.write(chunk.data)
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
    close: closeUnderlying,
  }
}
