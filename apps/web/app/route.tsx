/** @jsxImportSource preact */
import type { PublicConfig } from '@marathon/shared'
import { API_URL, Hero, htmlPage, longDate, PUBLIC_API } from '@/lite/html'
import { Register } from '@/lite/register'

export const dynamic = 'force-dynamic'

/**
 * The public registration page. A route handler, not a page.tsx, because every
 * App Router page ships the React runtime: more than this page's whole budget.
 */
export async function GET() {
  // If the API is down the form still loads, and fetches the details itself.
  const config = await fetch(`${API_URL}/public/config`, { next: { revalidate: 30 }, signal: AbortSignal.timeout(4000) })
    .then((r) => (r.ok ? (r.json() as Promise<PublicConfig>) : null)).catch(() => null)

  return htmlPage(
    <>
      <Hero title={config?.event_name ?? 'Marathon registration'} bib={config ? `RACE DAY · ${config.event_date.slice(0, 4)}` : 'RACE DAY'}>
        {config && <p class="mt-3 text-lg font-semibold">{longDate(config.event_date)}<br />{config.venue}</p>}
      </Hero>
      <main>
        <noscript><p class="p-4 font-semibold">Turn on JavaScript in your browser to register.</p></noscript>
        <div id="app"><Register initialConfig={config} api={PUBLIC_API} /></div>
      </main>
    </>,
    {
      title: config ? `Register for ${config.event_name}` : 'Marathon registration',
      description: config ? `${config.event_name}, ${longDate(config.event_date)} at ${config.venue}. Register yourself, your family or your institution.` : undefined,
      // Lets a CDN absorb a burst of visitors.
      cache: config ? 'public, max-age=0, s-maxage=30, stale-while-revalidate=300' : 'no-store',
      boot: { config, api: PUBLIC_API },
      index: true,
    })
}
