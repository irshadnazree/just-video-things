import { Button, EmptyState, Glass, Surface } from '@irshadnazree/just-things-ui'
import { useEffect, useRef, useState } from 'react'

import { ACCEPT_ATTR, isSupportedName, sniffContainerFromMime } from '../../../shared/lib/formats'
import type { InputContainer } from '../../../shared/lib/formats'
import {
  filesFromDataTransfer,
  filesFromList,
  pickVideoFiles,
  pickVideoFolder,
  sourceHandleFromDataTransfer,
  supportsOpenPickers,
} from '../intake'
import type { PickedFiles } from '../intake'
import { useStore } from '../store'

const EXT_BY_CONTAINER: Record<InputContainer, string> = {
  mp4: 'mp4',
  mov: 'mov',
  webm: 'webm',
  mkv: 'mkv',
  ogv: 'ogv',
  ts: 'ts',
  avi: 'avi',
  wmv: 'wmv',
  flv: 'flv',
  '3gp': '3gp',
  mpg: 'mpg',
  m4a: 'm4a',
  mp3: 'mp3',
  wav: 'wav',
  opus: 'opus',
  flac: 'flac',
}

function pastedClip(file: File, stamp: string): File | null {
  const isVideo = file.type.startsWith('video/')
  const isAudio = file.type.startsWith('audio/')
  const supportedName = isSupportedName(file.name)
  if (!isVideo && !(isAudio && supportedName)) {
    return null
  }
  if (supportedName) {
    return file
  }
  const container = sniffContainerFromMime(file.type)
  const ext = container ? EXT_BY_CONTAINER[container] : 'mp4'
  return new File([file], `pasted-${stamp}.${ext}`, { type: file.type, lastModified: Date.now() })
}

export function AddButtons({ compact, disabled }: { compact?: boolean; disabled?: boolean }) {
  const addFiles = useStore((s) => s.addFiles)
  const filesInput = useRef<HTMLInputElement>(null)
  const folderInput = useRef<HTMLInputElement>(null)

  const onPick = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) {
      addFiles(filesFromList(e.target.files))
    }
    e.target.value = ''
  }

  const openPicker = (picker: () => Promise<PickedFiles>, fallback: HTMLInputElement | null) => {
    if (!supportsOpenPickers) {
      fallback?.click()
      return
    }
    picker().then(
      ({ files, source }) => addFiles(files, source),
      (error: unknown) => {
        if (!(error instanceof DOMException && error.name === 'AbortError')) {
          fallback?.click()
        }
      },
    )
  }

  return (
    <>
      <input ref={filesInput} type="file" multiple accept={ACCEPT_ATTR} hidden onChange={onPick} />
      <input
        ref={folderInput}
        type="file"
        hidden
        onChange={onPick}
        {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
      />
      <Button
        size={compact ? 'sm' : 'md'}
        variant={compact ? 'ghost' : 'primary'}
        disabled={disabled}
        onClick={() => openPicker(pickVideoFiles, filesInput.current)}
      >
        Add files
      </Button>
      <Button
        size={compact ? 'sm' : 'md'}
        variant={compact ? 'ghost' : 'secondary'}
        disabled={disabled}
        onClick={() => openPicker(pickVideoFolder, folderInput.current)}
      >
        Add folder
      </Button>
    </>
  )
}

/** Whole-window drop target and clipboard paste. */
export function DropOverlay() {
  const addFiles = useStore((s) => s.addFiles)
  const running = useStore((s) => s.running)
  const [active, setActive] = useState(false)
  const depth = useRef(0)

  useEffect(() => {
    const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes('Files')
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) {
        return
      }
      e.preventDefault()
      depth.current++
      setActive(true)
    }
    const over = (e: DragEvent) => {
      if (!hasFiles(e)) {
        return
      }
      e.preventDefault()
      if (e.dataTransfer) {
        e.dataTransfer.dropEffect = running ? 'none' : 'copy'
      }
    }
    const leave = () => {
      depth.current = Math.max(0, depth.current - 1)
      if (!depth.current) {
        setActive(false)
      }
    }
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) {
        return
      }
      e.preventDefault()
      depth.current = 0
      setActive(false)
      if (!running && e.dataTransfer) {
        const source = sourceHandleFromDataTransfer(e.dataTransfer)
        void Promise.all([filesFromDataTransfer(e.dataTransfer), source]).then(([files, handle]) =>
          addFiles(files, handle),
        )
      }
    }
    const paste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null
      if (running || target?.closest('input, textarea')) {
        return
      }
      const files = e.clipboardData?.files
      if (!files?.length) {
        return
      }
      const stamp = new Date().toISOString().replaceAll(/[:.]/g, '-').slice(0, 19)
      const pasted = Array.from(files)
        .map((file) => pastedClip(file, stamp))
        .filter((file): file is File => file !== null)
      if (pasted.length) {
        addFiles(filesFromList(pasted))
      }
    }
    window.addEventListener('dragenter', enter)
    window.addEventListener('dragover', over)
    window.addEventListener('dragleave', leave)
    window.addEventListener('drop', drop)
    window.addEventListener('paste', paste)
    return () => {
      window.removeEventListener('dragenter', enter)
      window.removeEventListener('dragover', over)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('drop', drop)
      window.removeEventListener('paste', paste)
    }
  }, [addFiles, running])

  if (!active) {
    return null
  }
  return (
    <div className="drop-overlay" aria-hidden>
      <Glass className="drop-overlay-inner">
        {running ? 'Wait for the current run to finish' : 'Drop videos or folders'}
      </Glass>
    </div>
  )
}

/** What the converter shows before any videos are added. */
export function IntakeEmpty() {
  const setSettingsOpen = useStore((s) => s.setSettingsOpen)
  return (
    <div className="empty">
      <Surface padding="none" className="empty-surface">
        <EmptyState
          titleAs="h1"
          icon={
            <svg
              viewBox="0 0 48 48"
              width="48"
              height="48"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              aria-hidden
            >
              <rect x="6" y="10" width="36" height="28" rx="3" />
              <path d="M14 10v28M34 10v28M6 19h8M6 29h8M34 19h8M34 29h8" />
              <path d="M20 18l10 6-10 6V18Z" />
            </svg>
          }
          title={
            <>
              <span className="for-pointer">Drop videos or whole folders</span>
              <span className="for-touch">Add videos or whole folders</span>
            </>
          }
          description="Convert and compress in bulk. Everything runs on this device; nothing is uploaded."
          actions={<AddButtons />}
          footer="MP4 · MOV · WebM · MKV · M4V · 3GP · OGV"
        >
          <p className="jt-muted empty-hint for-pointer">
            You can also paste a video with {'⌘V\u00a0/\u00a0Ctrl+V'}.
          </p>
          <Button variant="ghost" className="empty-settings" onClick={() => setSettingsOpen(true)}>
            Choose format and settings first
          </Button>
        </EmptyState>
      </Surface>
    </div>
  )
}
