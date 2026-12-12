import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { BrowserStart } from './browser/BrowserStart'
import { browserPlay } from './browser/transport'
import './styles.css'
import './notebook.css'
import './table-appearance.css'
import './club.css'
import './playerView.css'
import './lounge.css'
import './settings.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>{browserPlay ? <BrowserStart /> : <App />}</StrictMode>,
)
