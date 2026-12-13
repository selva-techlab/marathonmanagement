'use client'
import type { Html5Qrcode } from 'html5-qrcode'
import { useEffect, useRef, useState } from 'react'

/** Rear-camera QR reader. Stays mounted while paused, so the next scan starts at once. */
export function QrScanner({ paused, onCode }: { paused: boolean; onCode: (text: string) => void }) {
  const [problem, setProblem] = useState('')
  const [attempt, setAttempt] = useState(0)
  const scanner = useRef<Html5Qrcode | null>(null)
  const handle = useRef(onCode)
  const isPaused = useRef(paused)
  useEffect(() => { handle.current = onCode; isPaused.current = paused })

  useEffect(() => {
    let closed = false
    const started = (async () => {
      const { Html5Qrcode, Html5QrcodeSupportedFormats } = await import('html5-qrcode')
      if (closed) return
      const s = new Html5Qrcode('qr-view', { formatsToSupport: [Html5QrcodeSupportedFormats.QR_CODE], verbose: false })
      const qrbox = (w: number, h: number) => { const n = Math.max(50, Math.floor(Math.min(w, h) * 0.75)); return { width: n, height: n } }
      await s.start({ facingMode: 'environment' }, { fps: 10, qrbox },
        (text) => { if (!isPaused.current) handle.current(text) }, () => {})
      scanner.current = s
    })().catch(() => {
      if (!closed) setProblem('The camera did not start. Allow camera access for this site, or find the runner by bib or name below.')
    })
    return () => {
      closed = true
      void started.then(async () => {
        const s = scanner.current
        scanner.current = null
        if (s) { await s.stop().catch(() => {}); s.clear() }
      })
    }
  }, [attempt])

  useEffect(() => {
    try { if (paused) scanner.current?.pause(true); else scanner.current?.resume() } catch { /* camera not running */ }
  }, [paused])

  return (
    <div className={paused ? 'hidden' : ''}>
      {problem && (
        <div className="panel mb-3">
          <p className="mb-3">{problem}</p>
          <button className="btn-plain" onClick={() => { setProblem(''); setAttempt((n) => n + 1) }}>Start camera</button>
        </div>
      )}
      <div id="qr-view" className="overflow-hidden rounded-lg bg-night" />
    </div>
  )
}
