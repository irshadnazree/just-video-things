import type { EngineErrorCode } from './protocol'

/** Why a file failed, in a form that can cross `postMessage` and sit in the store. */
export interface EngineFailure {
  code: EngineErrorCode
  /** Plain-language explanation and next step. */
  message: string
  /** The failing step and the browser's own error text, for bug reports. */
  detail?: string
}

/** Error thrown by the video engine with a stable machine-readable code. */
export class EngineError extends Error {
  readonly code: EngineErrorCode
  readonly detail?: string

  constructor(code: EngineErrorCode, message: string, detail?: string) {
    super(message)
    this.name = 'EngineError'
    this.code = code
    this.detail = detail
  }
}

/** Formats an error with its name and every underlying cause. */
export function describeError(error: unknown): string {
  if (!(error instanceof Error)) {
    return String(error)
  }
  const own = `${error.name}: ${error.message}`
  return error.cause === undefined ? own : `${own} (${describeError(error.cause)})`
}

export function toFailure(error: unknown): EngineFailure {
  if (error instanceof EngineError) {
    return { code: error.code, message: error.message, detail: error.detail }
  }
  return {
    code: 'encode-failed',
    message: 'Something went wrong while converting this video. Try again, or try another format.',
    detail: describeError(error),
  }
}

function rootName(error: unknown): string {
  if (!(error instanceof Error)) {
    return ''
  }
  return error.cause === undefined ? error.name : rootName(error.cause)
}

function saveError(step: string, error: unknown): EngineError {
  const detail = `${step}: ${describeError(error)}`
  switch (rootName(error)) {
    case 'NoModificationAllowedError':
    case 'InvalidStateError':
      return new EngineError(
        'write-failed',
        'Your computer blocked the output file while it was being saved. A virus scanner, a sync app like OneDrive, or another program may be using it, or the folder may be read-only. Try a different folder, or save to Downloads.',
        detail,
      )
    case 'NotAllowedError':
    case 'SecurityError':
      return new EngineError(
        'write-failed',
        'The browser doesn’t have permission to save in this folder. Choose the folder again and allow changes.',
        detail,
      )
    case 'NotFoundError':
      return new EngineError(
        'write-failed',
        'The output folder or file was moved, renamed or deleted. Choose the folder again.',
        detail,
      )
    case 'TypeMismatchError':
      return new EngineError(
        'write-failed',
        'A folder with the same name as the output is in the way. Rename it, or choose a different folder.',
        detail,
      )
    case 'QuotaExceededError':
      return new EngineError(
        'disk-full',
        'There isn’t enough free space to save this video. Free up some space, or choose a folder on another drive.',
        detail,
      )
    default:
      return new EngineError(
        'write-failed',
        'The output file couldn’t be saved. Try a different folder, or save to Downloads.',
        detail,
      )
  }
}

/**
 * Runs a step that writes the output, so its failure is not mistaken for a
 * source or encoder failure. `step` names it in the technical detail.
 *
 * @throws {EngineError} `write-failed` or `disk-full`.
 */
export async function savingOutput<T>(step: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    throw error instanceof EngineError ? error : saveError(step, error)
  }
}

const ERROR_LABELS: Record<EngineErrorCode, { short: string; heading: string }> = {
  'unsupported-input': { short: 'Not supported', heading: 'This file isn’t supported' },
  'no-encoder': { short: 'Format unavailable', heading: 'This browser can’t make that format' },
  'no-audio': { short: 'No audio', heading: 'This video has no audio' },
  'decode-failed': { short: 'Can’t read video', heading: 'Couldn’t read this video' },
  'encode-failed': { short: 'Couldn’t convert', heading: 'Couldn’t convert this video' },
  'out-of-memory': { short: 'Out of memory', heading: 'Ran out of browser memory' },
  'read-failed': { short: 'Source changed', heading: 'Couldn’t open the original file' },
  'write-failed': { short: 'Couldn’t save', heading: 'Couldn’t save the output' },
  'disk-full': { short: 'Not enough space', heading: 'Not enough space to save' },
  cancelled: { short: 'Cancelled', heading: 'Cancelled' },
}

/** Compact label for file list rows. */
export function shortErrorLabel(code: EngineErrorCode): string {
  return ERROR_LABELS[code].short
}

export function errorHeading(code: EngineErrorCode): string {
  return ERROR_LABELS[code].heading
}
