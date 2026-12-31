import type { Metadata } from 'next'
import localFont from 'next/font/local'
import { DuckDBProvider } from '@/contexts/DuckDBContext'
import { PRELOADED_BUNDLE } from '@/lib/duckdbConfig'
import { OTHER_SERVERS_SCRIPT } from '@/lib/otherServers'
import './fonts/fonts.css'
import './critical.css'
import './globals.css'

// Loaded ahead of time. fonts.css adds the other alphabets under the same names.
// The development server ignores `declarations` and names a font after its constant.
const Inter = localFont({
  src: './fonts/inter-latin.woff2',
  weight: '100 900',
  variable: '--font-inter',
  declarations: [
    { prop: 'font-family', value: 'Inter' },
    { prop: 'unicode-range', value: 'U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD' },
  ],
})

const JetBrainsMono = localFont({
  src: './fonts/jetbrains-mono-latin.woff2',
  weight: '100 800',
  variable: '--font-jetbrains-mono',
  // It would be Arial, ahead of the monospaced fonts of the system
  adjustFontFallback: false,
  declarations: [
    { prop: 'font-family', value: 'JetBrains Mono' },
    { prop: 'unicode-range', value: 'U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD' },
  ],
})

export const metadata: Metadata = {
  title: 'HomeBench',
  description: 'A privacy-by-design in-browser SQL workbench powered by DuckDB-WASM. Analyze your data locally without ever sending it to a server.',
  // For Settings, and for scripts/verify-site.js
  other: { version: process.env.VERSION! },
}

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <html lang="en" className="dark">
      <head>
        <script dangerouslySetInnerHTML={{ __html: OTHER_SERVERS_SCRIPT }} />
        {/* Starts the engine's download before any script runs. Its worker then reads it from the browser's cache. */}
        <link rel="preload" href={PRELOADED_BUNDLE.mainModule} as="fetch" type="application/wasm" crossOrigin="anonymous" />
        <link rel="preload" href={PRELOADED_BUNDLE.mainWorker} as="script" crossOrigin="anonymous" />
      </head>
      <body className={`${Inter.variable} ${JetBrainsMono.variable} font-sans pb-10`}>
        <DuckDBProvider>
          {children}
        </DuckDBProvider>
      </body>
    </html>
  )
}
