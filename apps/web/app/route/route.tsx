/** @jsxImportSource preact */
import { API_URL, Hero, htmlPage, Message, PUBLIC_API } from '@/lite/html'

interface Route {
  code: string; title: string; maps_url: string | null; has_map: boolean; is_pdf: boolean; version: number
  points: { kind: 'WATER' | 'AID' | 'MEDICAL'; name: string; km: number }[]
}
const KINDS = { WATER: 'Water point', AID: 'Aid station', MEDICAL: 'Medical point' }

/** Google lets two kinds of link show inside another page. Everything else becomes a button. */
function embeddable(link: string): string | null {
  const u = new URL(link)
  if (u.pathname.startsWith('/maps/embed')) return link
  const mid = u.pathname.startsWith('/maps/d/') && u.searchParams.get('mid') // a "My Maps" drawing
  return mid ? `https://www.google.com/maps/d/embed?mid=${encodeURIComponent(mid)}` : null
}

/** Published routes, one section per category. No JavaScript. */
export async function GET() {
  const res = await fetch(`${API_URL}/public/routes`, { next: { revalidate: 10 }, signal: AbortSignal.timeout(10_000) }).catch(() => null)
  if (!res?.ok) return htmlPage(<Message title="Route not loaded" text="Our server did not reply. This page will try again by itself." />, { title: 'Route not loaded', status: 503, cache: 'no-store', refresh: '8' })
  const { routes } = (await res.json()) as { routes: Route[] }

  return htmlPage(
    <>
      <Hero title="Race route">
        {routes.length > 1 && <p class="mt-3 flex flex-wrap gap-2">{routes.map((r) => <a key={r.code} href={`#${r.code}`} class="inline-flex min-h-11 items-center rounded-full bg-white px-5 font-semibold text-[#a8341f]">{r.code}</a>)}</p>}
      </Hero>
      <main class="mx-auto max-w-3xl px-4 py-6">
        {!routes.length && <p class="panel">The route will be published here soon.</p>}
        {routes.map((r) => {
          const map = `${PUBLIC_API}/public/routes/${encodeURIComponent(r.code)}/map?v=${r.version}`
          const embed = r.maps_url && embeddable(r.maps_url)
          return (
            <section key={r.code} id={r.code} class="mb-10 scroll-mt-4">
              <h2 class="mb-3 text-4xl">{r.code} <span class="text-2xl text-muted">{r.title}</span></h2>
              {r.has_map && (r.is_pdf
                ? <p class="mb-3"><a class="btn" href={map}>Open the {r.code} route map (PDF)</a></p>
                : <a href={map}><img class="mb-3 w-full rounded-xl border border-line" src={map} alt={`Map of the ${r.code} route`} loading="lazy" /></a>)}
              {embed && <iframe class="mb-3 h-96 w-full rounded-xl border border-line" src={embed} title={`${r.code} route on Google Maps`} loading="lazy" referrerpolicy="no-referrer-when-downgrade" />}
              {r.maps_url && !embed && <p class="mb-3"><a class="btn-plain" href={r.maps_url} target="_blank" rel="noreferrer">Open the {r.code} route in Google Maps</a></p>}
              {r.points.length > 0 && (
                <div class="panel">
                  <h3 class="mb-2 text-xl">Along the way</h3>
                  <table class="w-full">
                    <thead class="sr-only"><tr><th>Distance</th><th>Place</th><th>Type</th></tr></thead>
                    <tbody>{r.points.map((p) => (
                      <tr key={`${p.km}${p.name}`} class="border-b border-line last:border-0"><td class="w-24 py-2 font-semibold whitespace-nowrap tabular-nums">{p.km} km</td><td class="py-2 pr-2">{p.name}</td><td class="py-2 text-right text-muted">{KINDS[p.kind]}</td></tr>
                    ))}</tbody>
                  </table>
                </div>
              )}
            </section>
          )
        })}
      </main>
    </>,
    { title: 'Race route', description: 'Route maps with water, aid and medical points.', cache: 'public, max-age=0, s-maxage=10, stale-while-revalidate=60', index: true })
}
