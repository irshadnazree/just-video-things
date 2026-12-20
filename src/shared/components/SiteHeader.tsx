import { AppHeader, AppHeaderBadge, ThemeToggle } from '@irshadnazree/just-things-ui'

import { handleNavClick } from '../lib/router'

type Route = '/'

/** The shared just video things header: wordmark home link, local-only badge, Convert link, Source and theme. */
export function SiteHeader({ current, badgeTitle }: { current?: Route; badgeTitle: string }) {
  return (
    <AppHeader
      className="topbar"
      app="video"
      homeRender={<a href="/" onClick={(e) => handleNavClick(e, '/')} />}
      badge={<AppHeaderBadge title={badgeTitle}>Runs locally</AppHeaderBadge>}
      nav={
        <a
          href="/"
          aria-current={current === '/' ? 'page' : undefined}
          onClick={(e) => handleNavClick(e, '/')}
        >
          Convert
        </a>
      }
      actions={
        <>
          <a
            href="https://github.com/irshadnazree/just-video-things"
            target="_blank"
            rel="noreferrer"
          >
            Source
          </a>
          <ThemeToggle />
        </>
      }
    />
  )
}
