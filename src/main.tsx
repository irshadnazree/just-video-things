import '@irshadnazree/just-things-ui/styles.css'
import './index.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import { Router } from './Router.tsx'

const root = document.getElementById('root')
if (!root) {
  throw new Error('Missing #root element')
}

createRoot(root).render(
  <StrictMode>
    <Router />
  </StrictMode>,
)
