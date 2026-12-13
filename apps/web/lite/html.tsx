/** @jsxImportSource preact */
import type { ComponentChildren } from 'preact'
import { renderToString } from 'preact-render-to-string'
import { CSS, PRELOAD, SCRIPT } from './generated'

export { longDate } from './format'

/** What the browser uses: an absolute address, or "/api" when Next.js forwards to the API (see next.config.ts). */
export const PUBLIC_API = (process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:8787').replace(/\/$/, '')
/** What this server uses. A path means nothing here, so it goes straight to the API process. */
export const API_URL = PUBLIC_API.startsWith('/') ? (process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:8787') : PUBLIC_API

/** A complete HTML page without the Next.js/React runtime. CSS is inline, so it draws after one round trip. */
export function htmlPage(body: ComponentChildren, o: {
  title: string; description?: string; status?: number; cache: string; refresh?: string; boot?: object; index?: boolean
}): Response {
  const page = renderToString(
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{o.title}</title>
        {o.description && <meta name="description" content={o.description} />}
        {!o.index && <meta name="robots" content="noindex" />}
        {o.refresh && <meta httpEquiv="refresh" content={o.refresh} />}
        <meta name="theme-color" content="#c8432b" />
        <link rel="icon" href="/icon.svg" type="image/svg+xml" />
        {['barlow-regular', 'barlowcondensed-extrabold'].map((f) => <link key={f} rel="preload" href={`/fonts/${f}.woff2`} as="font" type="font/woff2" crossOrigin="anonymous" />)}
        <style dangerouslySetInnerHTML={{ __html: CSS }} />
        {o.boot && PRELOAD.map((href) => <link key={href} rel="modulepreload" href={href} />)}
        {o.boot && <script type="module" src={SCRIPT} />}
      </head>
      <body>
        {process.env.NEXT_PUBLIC_DEMO === '1' && <p class="demo-bar">Demo: sample data only. No real money is taken and no messages are sent. Do not enter real personal details.</p>}
        {body}
        <Footer clearBar={!!o.boot} />
        {o.boot && <script id="boot" type="application/json" dangerouslySetInnerHTML={{ __html: JSON.stringify(o.boot).replace(/</g, '\\u003c') }} />}
      </body>
    </html>)
  return new Response('<!doctype html>' + page, {
    status: o.status ?? 200, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': o.cache },
  })
}

/** `clearBar` leaves room for the fixed payment bar on phones. */
const Footer = ({ clearBar }: { clearBar: boolean }) => (
  <footer class={`mx-auto flex max-w-5xl flex-wrap gap-x-5 gap-y-1 border-t border-line px-4 pt-4 text-sm print:hidden ${clearBar ? 'pb-36 lg:pb-6' : 'mt-8 pb-6'}`}>
    {[['/', 'Register'], ['/route', 'Route'], ['/volunteer', 'Volunteer at the event'], ['/organiser', 'Organiser Login']].map(([href, text]) =>
      <a key={href} class="inline-flex min-h-10 items-center font-semibold text-link underline" href={href}>{text}</a>)}
  </footer>
)

/** Running-track lanes, a finish line and a bib. Decoration, so hidden from screen readers and small phones. */
const Lanes = ({ bib }: { bib: string }) => (
  <svg viewBox="80 20 520 400" aria-hidden="true" class="hidden w-full self-end md:block print:hidden">
    <defs><pattern id="chk" width="16" height="16" patternUnits="userSpaceOnUse"><path fill="#fff" d="M0 0h16v16H0z" /><path fill="#151515" d="M8 0h8v8H8zM0 8h8v8H0z" /></pattern></defs>
    <g fill="none" stroke="#fff" stroke-width="3" opacity=".9">
      {[0, 1, 2, 3, 4, 5, 6].map((i) => <ellipse key={i} cx="560" cy="470" rx={210 + i * 45} ry={170 + i * 35} />)}
    </g>
    <rect x="90" y="300" width="300" height="22" fill="url(#chk)" transform="rotate(-38 240 311)" />
    <g transform="rotate(-7 300 140)" text-anchor="middle" fill="#151515">
      <rect x="200" y="56" width="230" height="160" rx="10" fill="#fff" />
      <path fill="#ffd400" d="M200 92h230v22H200z" />
      <g fill="none" stroke="#999" stroke-width="2"><circle cx="220" cy="76" r="6" /><circle cx="410" cy="76" r="6" /></g>
      <text x="315" y="109" font-weight="700" font-size="14">{bib}</text>
      <text x="315" y="190" font-weight="800" font-size="78" class="font-display">1042</text>
    </g>
  </svg>
)

/** Red page header. `bib` adds the track picture on wide screens. */
export const Hero = ({ title, bib, children }: { title: string; bib?: string; children?: ComponentChildren }) => (
  <header class="overflow-hidden bg-track text-white print:bg-white print:text-ink">
    <div class="border-b-[3px] border-acc print:hidden">
      <div class="mx-auto flex min-h-15 max-w-5xl items-center gap-2 px-4">
        <a href="/" class="flex min-h-11 flex-1 items-center gap-2 font-display text-2xl font-extrabold"><img src="/icon.svg" alt="" width="36" height="36" />Register</a>
        <a href="/route" class="inline-flex min-h-11 items-center px-3 font-semibold underline-offset-4 hover:underline">Route</a>
        <a href="/organiser" class="inline-flex min-h-11 items-center rounded-full bg-white px-4 text-sm font-semibold text-[#a8341f]">Organiser Login</a>
      </div>
    </div>
    <div class={`mx-auto px-4 ${bib ? 'grid max-w-5xl items-center gap-6 md:grid-cols-[1.2fr_1fr]' : 'max-w-xl'}`}>
      <div class={bib ? 'py-8 md:py-12' : 'py-7'}>
        <h1 class={`text-balance ${bib ? 'text-[clamp(2.75rem,7vw,4.75rem)]' : 'text-4xl'}`}>{title}</h1>
        {children}
      </div>
      {bib && <Lanes bib={bib} />}
    </div>
  </header>
)

export const Message = ({ title, text }: { title: string; text: string }) => (
  <>
    <Hero title={title} />
    <main class="mx-auto max-w-xl px-4 py-6"><p class="mb-4 text-lg">{text}</p><a class="btn" href="/">Go to registration</a></main>
  </>
)
