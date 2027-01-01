import { Button, EmptyState, InfoIcon } from '@irshadnazree/just-things-ui'
import { useState } from 'react'

import { errorHeading } from '../../../engine/errors'
import type { EngineFailure } from '../../../engine/errors'
import { formatBytes, formatTimecode } from '../../../shared/lib/format-bytes'
import type { Settings } from '../../../shared/lib/settings'
import { useStore } from '../store'
import type { Item } from '../store'

function failureReport(item: Item, failure: EngineFailure, settings: Settings): string {
  const video = item.meta?.video
  const source = [
    item.file.name.split('.').at(-1),
    formatBytes(item.file.size),
    item.meta && formatTimecode(item.meta.durationSec),
    video && `${video.width}×${video.height}`,
    video?.codec,
    item.meta?.audio?.codec,
  ]
  return [
    `${errorHeading(failure.code)} [${failure.code}]`,
    `Detail: ${failure.detail ?? failure.message}`,
    `Source: ${source.filter(Boolean).join(' · ')}`,
    `Output: ${settings.format} · video ${settings.videoCodec} · save to ${settings.output.destination} · if name exists ${settings.output.conflict}`,
    `Progress: ${Math.round((item.progress ?? 0) * 100)}%`,
    `Browser: ${navigator.userAgent}`,
  ].join('\n')
}

function CopyDetails({ text }: { text: string }) {
  const [label, setLabel] = useState('Copy details')
  return (
    <Button
      size="sm"
      variant="ghost"
      onClick={() => {
        navigator.clipboard.writeText(text).then(
          () => setLabel('Copied'),
          () => setLabel('Couldn’t copy'),
        )
      }}
    >
      {label}
    </Button>
  )
}

function FixActions({ item, code }: { item: Item; code: EngineFailure['code'] }) {
  const running = useStore((s) => s.running)
  const destination = useStore((s) => s.settings.output.destination)
  const chooseFolder = useStore((s) => s.chooseFolder)
  const removeItem = useStore((s) => s.removeItem)
  const update = useStore((s) => s.update)

  if (code === 'write-failed' || code === 'disk-full') {
    return (
      <>
        {destination === 'folder' && (
          <Button
            size="sm"
            variant="primary"
            disabled={running}
            onClick={() => void chooseFolder()}
          >
            Choose another folder
          </Button>
        )}
        {destination !== 'files' && (
          <Button
            size="sm"
            variant="secondary"
            disabled={running}
            onClick={() => update((d) => void (d.output.destination = 'files'))}
          >
            Save to Downloads
          </Button>
        )}
      </>
    )
  }
  if (code === 'read-failed' || code === 'unsupported-input' || code === 'decode-failed') {
    return (
      <Button size="sm" variant="secondary" disabled={running} onClick={() => removeItem(item.id)}>
        Remove video
      </Button>
    )
  }
  return null
}

/** Explains why a video failed, with fixes and a copyable technical report. */
export function FailureMessage({ item, failure }: { item: Item; failure: EngineFailure }) {
  const settings = useStore((s) => s.settings)
  const report = failureReport(item, failure, settings)
  return (
    <div className="preview-message preview-failure" role="status">
      <EmptyState
        titleAs="p"
        icon={<InfoIcon size={28} />}
        title={errorHeading(failure.code)}
        description={failure.message}
        actions={
          <>
            <FixActions item={item} code={failure.code} />
            <CopyDetails key={report} text={report} />
          </>
        }
      >
        {failure.detail && <p className="jt-muted failure-detail">{failure.detail}</p>}
      </EmptyState>
    </div>
  )
}
