import { defineConfig } from 'cf/config'

export default defineConfig({
  worker: {
    name: 'just-video-things',
    compatibilityDate: '2026-12-01',
    assets: { notFoundHandling: '404-page' },
    domains: ['video.ruxera.com'],
  },
})
