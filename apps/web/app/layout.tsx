import type { Metadata, Viewport } from 'next'
import './globals.css'

// Volunteer and organizer screens. Runner-facing pages are route handlers (see lite/).
export const metadata: Metadata = { title: 'Marathon', robots: { index: false }, icons: '/icon.svg' }
export const viewport: Viewport = { themeColor: '#c8432b' }

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en"><body>
      {process.env.NEXT_PUBLIC_DEMO === '1' && <p className="demo-bar">Demo: sample data only. Do not enter real personal details.</p>}
      {children}
    </body></html>
  )
}
