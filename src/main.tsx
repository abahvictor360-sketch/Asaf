import '@fontsource-variable/hanken-grotesk'
import '@fontsource-variable/jetbrains-mono'
import { createRoot } from 'react-dom/client'
import { platform } from './lib/platform'
import { App } from './ui/App'
import './ui/app.css'

createRoot(document.getElementById('root')!).render(<App />)

// Offline support for the web version; the installed apps already carry their files.
if (platform === 'web' && import.meta.env.PROD && 'serviceWorker' in navigator) void navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`)
