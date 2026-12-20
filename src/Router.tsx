import ConvertPage from './features/convert/ConvertPage.tsx'
import NotFoundPage from './features/not-found/NotFoundPage.tsx'
import { isHomePath, usePathname } from './shared/lib/router'

export function Router() {
  const pathname = usePathname()
  if (!isHomePath(pathname)) {
    return <NotFoundPage />
  }
  return <ConvertPage />
}
