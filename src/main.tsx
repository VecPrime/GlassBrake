import { createRoot } from 'react-dom/client'
import App from './App'
import './index.css'

import { getCurrentWindow } from '@tauri-apps/api/window'

createRoot(document.getElementById('root')!).render(<App />)

// The window starts hidden so the blank webview is never seen.
setTimeout(() => void getCurrentWindow().show().catch(() => {}), 60)
