import { Button, EmptyState, Surface } from '@irshadnazree/just-things-ui'
import { useState } from 'react'

import { Section } from '../../shared/components/controls'
import { SettingsDock } from '../../shared/components/SettingsDock'
import { SiteHeader } from '../../shared/components/SiteHeader'

export default function ConvertPage() {
  const [settingsOpen, setSettingsOpen] = useState(false)
  return (
    <div className="app">
      <SiteHeader current="/" badgeTitle="Videos are processed with WebCodecs in your browser" />
      <SettingsDock open={settingsOpen} onOpenChange={setSettingsOpen}>
        <Section title="Format">
          <p className="note">Video converter engine coming in the next phase.</p>
        </Section>
      </SettingsDock>
      <main className="main">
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
                  <path d="M21 19l9 5-9 5v-10Z" />
                </svg>
              }
              title="Drop videos or whole folders"
              description="Convert and compress in bulk. Everything runs on this device; nothing is uploaded."
              footer="MP4 · MOV · WebM · MKV · M4V · 3GP · OGV"
            >
              <Button
                variant="ghost"
                className="empty-settings"
                onClick={() => setSettingsOpen(true)}
              >
                Choose format and settings first
              </Button>
            </EmptyState>
          </Surface>
        </div>
      </main>
    </div>
  )
}
