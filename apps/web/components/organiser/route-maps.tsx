'use client'
import { useState, type FormEvent } from 'react'
import { Labelled, Notice, Tag } from '../ui'
import { orgApi, shrinkPhoto, uploadFile, useAction, useOrg } from './session'

interface Point { id: string; kind: 'WATER' | 'AID' | 'MEDICAL'; name: string; km: number }
interface Route { code: string; title: string; maps_url: string | null; published: boolean; map_url: string | null; is_pdf: boolean; points: Point[] }
const KINDS = { WATER: 'Water point', AID: 'Aid station', MEDICAL: 'Medical point' } as const

export function RouteMaps() {
  const { data, error, reload } = useOrg<{ routes: Route[] }>('/routes')
  if (error) return <Notice tone="bad">{error}</Notice>
  if (!data) return <p>Loading…</p>
  return (
    <div className="space-y-5">
      <p>Runners see published routes on the <a className="font-semibold text-link underline" href="/route" target="_blank">public Route page</a>.</p>
      {data.routes.map((r) => <RouteCard key={r.code} route={r} reload={reload} />)}
    </div>
  )
}

function RouteCard({ route: r, reload }: { route: Route; reload: () => Promise<void> }) {
  const { busy, error, run } = useAction()
  const [link, setLink] = useState(r.maps_url ?? '')
  const path = `/routes/${encodeURIComponent(r.code)}`
  const save = (body: object) => run(async () => { await orgApi(path, { method: 'PUT', body }); await reload() })
  const upload = (file: File | undefined) => file && void run(async () => {
    await orgApi(path, { method: 'PUT', body: { map_path: await uploadFile('/routes/upload', await shrinkPhoto(file, 2400), 10) } })
    await reload()
  })
  const addPoint = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const form = e.currentTarget, f = new FormData(form)
    void run(async () => {
      await orgApi(`${path}/points`, { body: { kind: f.get('kind'), name: f.get('name'), km: Number(f.get('km')) } })
      form.reset()
      await reload()
    })
  }
  return (
    <section className="panel">
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <h2 className="flex-1 text-3xl">{r.code} <span className="text-xl text-muted">{r.title}</span></h2>
        <Tag tone={r.published ? 'ok' : 'plain'}>{r.published ? 'Published' : 'Hidden'}</Tag>
        <button className={r.published ? 'btn-plain' : 'btn'} disabled={busy} onClick={() => void save({ published: !r.published })}>{r.published ? 'Hide from public' : 'Publish'}</button>
      </div>
      {error && <Notice tone="bad">{error}</Notice>}
      <div className="grid gap-5 lg:grid-cols-2">
        <div className="space-y-4">
          {r.map_url && (r.is_pdf ? <p><a className="font-semibold text-link underline" href={r.map_url} target="_blank">Open the uploaded PDF</a></p>
            : <img className="max-h-72 rounded-lg border border-line" src={r.map_url} alt={`Uploaded ${r.code} route map`} />)}
          <Labelled label={r.map_url ? 'Replace the map (picture or PDF)' : 'Upload a map (picture or PDF)'}><input type="file" className="field py-2.5" disabled={busy} accept="image/jpeg,image/png,image/webp,application/pdf"
            onChange={(e) => { upload(e.target.files?.[0]); e.target.value = '' }} /></Labelled>
          {r.map_url && <button className="min-h-10 font-semibold text-link underline" disabled={busy} onClick={() => { if (confirm(`Remove the ${r.code} map?`)) void save({ map_path: null }) }}>Remove this map</button>}
          <div className="flex items-end gap-2">
            <div className="flex-1"><Labelled label="Or a Google Maps link"><input className="field" value={link} placeholder="https://" onChange={(e) => setLink(e.target.value)} /></Labelled></div>
            <button className="btn-plain" disabled={busy || link === (r.maps_url ?? '')} onClick={() => void save({ maps_url: link })}>Save</button>
          </div>
          <p className="text-sm text-muted">To show the map inside the page, use Google Maps &gt; Share &gt; Embed a map, or a My Maps link. An ordinary link appears as a button.</p>
        </div>
        <div>
          <h3 className="mb-2 text-xl">Points along the route</h3>
          {r.points.length ? <ul className="mb-4 divide-y divide-line">{r.points.map((p) => (
            <li key={p.id} className="flex items-center gap-3 py-1.5"><span className="w-16 font-semibold tabular-nums">{p.km} km</span><span className="flex-1">{p.name}<span className="block text-sm text-muted">{KINDS[p.kind]}</span></span>
              <button className="min-h-10 px-2 font-semibold text-link underline" aria-label={`Delete ${p.name}`} disabled={busy} onClick={() => void run(async () => { await orgApi(`/routes/points/${p.id}`, { method: 'DELETE' }); await reload() })}>Delete</button></li>
          ))}</ul> : <p className="mb-4">None yet.</p>}
          <form onSubmit={addPoint} className="grid grid-cols-[1fr_6rem] gap-3">
            <Labelled label="Type"><select name="kind" className="field">{Object.entries(KINDS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Labelled>
            <Labelled label="At km"><input name="km" type="number" step="0.01" min="0" max="200" className="field" required /></Labelled>
            <Labelled label="Name or place"><input name="name" className="field" required maxLength={100} /></Labelled>
            <button className="btn self-end" disabled={busy}>Add</button>
          </form>
        </div>
      </div>
    </section>
  )
}
