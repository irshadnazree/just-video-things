import { Surface } from '@irshadnazree/just-things-ui'
import { useEffect, useMemo } from 'react'

import { SettingsDock } from '../../shared/components/SettingsDock'
import { SiteHeader } from '../../shared/components/SiteHeader'
import { FileList } from './components/FileList'
import { DropOverlay, IntakeEmpty } from './components/Intake'
import { Preview } from './components/Preview'
import { RunBar } from './components/RunBar'
import { SettingsPanel } from './components/SettingsPanel'
import { PreviewRunner } from './preview'
import { useStore } from './store'

/** The Convert page: source videos on the left settings rail, preview + list in the workspace. */
export default function ConvertPage() {
  const hasItems = useStore((s) => s.items.length > 0)
  const settingsOpen = useStore((s) => s.settingsOpen)
  const setSettingsOpen = useStore((s) => s.setSettingsOpen)
  const loadCapabilities = useStore((s) => s.loadCapabilities)
  const previewRunner = useMemo(() => new PreviewRunner(), [])

  useEffect(() => {
    void loadCapabilities()
  }, [loadCapabilities])

  useEffect(() => () => previewRunner.dispose(), [previewRunner])

  return (
    <div className="app">
      <SiteHeader current="/" badgeTitle="Videos are processed with WebCodecs in your browser" />
      <SettingsDock open={settingsOpen} onOpenChange={setSettingsOpen} footer={<RunBar />}>
        <SettingsPanel />
      </SettingsDock>
      <main className="main">
        {hasItems ? (
          <Surface padding="none" className="workspace">
            <Preview runner={previewRunner} />
            <FileList />
          </Surface>
        ) : (
          <IntakeEmpty />
        )}
      </main>
      <DropOverlay />
    </div>
  )
}
