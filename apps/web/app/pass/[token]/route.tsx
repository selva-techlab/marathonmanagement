/** @jsxImportSource preact */
import { maskedAadhaar } from '@marathon/shared'
import QRCode from 'qrcode'
import { API_URL, Hero, htmlPage, longDate, Message } from '@/lite/html'

interface Pass {
  event: { event_name: string; event_date: string; venue: string; expo_info: string }
  order_code: string; payer_name: string; master_token: string | null
  runners: { registration_no: string; aadhaar_last4: string | null; full_name: string; bib_number: string | null; tshirt_size: string; tshirt_status: string; qr_token: string; collected: boolean; category_code: string }[]
}

const Qr = ({ svg, label }: { svg: string; label: string }) => <div role="img" aria-label={label} class="mx-auto w-full max-w-60" dangerouslySetInnerHTML={{ __html: svg }} />
const Pins = () => <div aria-hidden="true" class="flex justify-between">{[0, 1].map((i) => <span key={i} class="h-3 w-3 rounded-full border border-muted bg-paper" />)}</div>

/** Order pass (M… token) or one runner's pass (R… token), drawn as race bibs. No JavaScript. */
export async function GET(_req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  const res = await fetch(`${API_URL}/public/pass/${encodeURIComponent(token)}`, { cache: 'no-store', signal: AbortSignal.timeout(10_000) }).catch(() => null)
  if (res?.status === 404) return htmlPage(<Message title="Pass not found" text="Open the link from your WhatsApp message again." />, { title: 'Pass not found', status: 404, cache: 'no-store' })
  if (!res?.ok) return htmlPage(<Message title="Pass not loaded" text="Our server did not reply. This page will try again by itself." />, { title: 'Pass not loaded', status: 503, cache: 'no-store', refresh: '8' })

  const p = (await res.json()) as Pass
  const qr = (t: string) => QRCode.toString(t, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' })
  const several = p.runners.length > 1
  // A school of 500 would make a huge page; its runners get links instead of pictures.
  const codes = !p.master_token || (several && p.runners.length <= 15) ? await Promise.all(p.runners.map((r) => qr(r.qr_token))) : null

  return htmlPage(
    <>
      <Hero title={p.event.event_name}><p class="mt-1 text-lg">{longDate(p.event.event_date)}, {p.event.venue}</p></Hero>
      <main class="mx-auto max-w-xl px-4 py-6">
        <p class="mb-4">{p.event.expo_info}</p>
        {p.master_token && (
          <section class="panel mb-6 text-center border-2! border-dashed!">
            <Pins />
            <h2 class="mt-2 mb-1 text-3xl">{several ? `Pass for all ${p.runners.length} runners` : `Bib ${p.runners[0]!.bib_number ?? 'given at the expo'}`}</h2>
            <p class="mb-2 text-muted">{p.order_code}, {p.payer_name}</p>
            <Qr svg={await qr(p.master_token)} label="QR code for the kit counter" />
            <p class="mt-2">{several ? 'One person can show this at the expo and collect every kit.' : 'Show this at the expo to collect your kit.'} Take a screenshot in case there is no signal.</p>
            <Pins />
          </section>
        )}
        {several && <h2 class="mb-2 text-2xl">Runners</h2>}
        <ul>
          {p.runners.map((r, i) => (
            <li key={r.qr_token} class="panel mb-3 break-inside-avoid">
              <div class="flex items-center justify-between gap-3">
                <div>
                  <p class="figure inline-block rounded-lg bg-acc px-3 py-1.5 text-4xl text-night">{r.bib_number ?? 'Bib at expo'}</p>
                  <p class="mt-2 font-semibold">{r.full_name}</p>
                  <p class="text-muted">{r.category_code}, T-shirt {r.tshirt_size}{r.collected && ', kit collected'}</p>
                  <p class="text-sm text-muted">ID {r.registration_no}{r.aadhaar_last4 && <><br />Aadhaar {maskedAadhaar(r.aadhaar_last4)}</>}</p>
                </div>
                {codes && several && <div class="w-28 shrink-0"><Qr svg={codes[i]!} label={`QR code for ${r.full_name}`} /></div>}
              </div>
              {codes && !several && !p.master_token && <div class="mt-3"><Qr svg={codes[i]!} label="QR code for the kit counter" /></div>}
              {r.tshirt_status === 'SIZE_SWAP_REQUIRED' && <p class="mt-2 rounded-md bg-caution-bg px-3 py-2">Size {r.tshirt_size} ran out while you were paying. Your place is confirmed. Choose another size at the T-shirt counter.</p>}
              {several && <p class="mt-2 print:hidden"><a class="font-semibold text-link underline" href={`/pass/${r.qr_token}`}>Pass for {r.full_name} only</a></p>}
            </li>
          ))}
        </ul>
      </main>
    </>,
    { title: `${p.event.event_name} pass ${p.order_code}`, cache: 'private, no-store' })
}
