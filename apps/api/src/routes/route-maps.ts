import { randomUUID } from 'node:crypto'
import { Hono } from 'hono'
import { z } from 'zod'
import type { OrgVars } from '../auth'
import type { Deps } from '../context'
import { ApiError } from '../errors'
import { audit, uuid } from '../http'

const TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' } as const
type MapType = keyof typeof TYPES

/** Takes a Google Maps link, or the whole <iframe …> text from its "Embed a map" tab. Anything else is refused. */
const mapsUrl = z.string().trim().max(4000).transform((s, ctx) => {
  if (!s) return null
  const text = (/src="([^"]+)"/.exec(s)?.[1] ?? s).replace(/&amp;/g, '&')
  try {
    const u = new URL(text)
    if (u.protocol === 'https:' && (/^(www\.|maps\.)?google\.(com|co\.in)$/.test(u.hostname) || ['maps.app.goo.gl', 'goo.gl'].includes(u.hostname))) return u.href
  } catch { /* reported below */ }
  ctx.addIssue({ code: 'custom', message: 'Paste a Google Maps link that starts with https://' })
  return z.NEVER
})

/** Admin only: one route per category. */
export function routeMapRoutes({ sql, supabase, config }: Deps) {
  const app = new Hono<OrgVars>()
  const bucket = () => supabase.storage.from('routes')

  const categoryId = async (code: string) => {
    const [row] = await sql`select id from race_categories where code = ${code}`
    if (!row) throw new ApiError(404, 'NOT_FOUND', 'Category not found.')
    await sql`insert into routes (category_id) values (${row.id}) on conflict do nothing`
    return row.id as number
  }

  app.get('/routes', async (c) => {
    const routes = await sql`
      select c.code, c.title, r.map_path, r.maps_url, coalesce(r.published, false) as published,
             (select coalesce(json_agg(json_build_object('id', p.id, 'kind', p.kind, 'name', p.name, 'km', p.km) order by p.km), '[]')
                from route_points p where p.category_id = c.id) as points
      from race_categories c left join routes r on r.category_id = c.id where c.active order by c.sort_order, c.id`
    return c.json({ routes: await Promise.all(routes.map(async ({ map_path, ...r }) => ({
      ...r, map_url: map_path ? (await bucket().createSignedUrl(map_path, 3600)).data?.signedUrl ?? null : null, is_pdf: !!map_path?.endsWith('.pdf'),
    }))) })
  })

  app.put('/routes/:code', async (c) => {
    const b = z.object({
      maps_url: mapsUrl, published: z.boolean(), map_path: z.string().regex(/^[0-9a-f-]{36}\.(jpg|png|webp|pdf)$/).nullable(),
    }).partial().parse(await c.req.json())
    const code = c.req.param('code'), id = await categoryId(code)
    const [old] = await sql`select map_path, maps_url, published from routes where category_id = ${id}`
    const next = { ...old, ...b }
    if (next.published && !next.map_path && !next.maps_url)
      throw new ApiError(422, 'NO_MAP', 'A published route needs a map or a Google Maps link.')
    await sql`update routes set ${sql({ ...b, updated_at: new Date() } as never)} where category_id = ${id}`
    if (b.map_path !== undefined && old!.map_path && old!.map_path !== b.map_path) await bucket().remove([old!.map_path])
    await audit(sql, c.get('actor'), 'EDIT_ROUTE', code, b)
    config.reset()
    return c.json({ ok: true })
  })

  /** The browser uploads the map straight to storage with this one-time link, then saves the path with PUT. */
  app.post('/routes/upload', async (c) => {
    const { content_type } = z.object({
      content_type: z.enum(Object.keys(TYPES) as [MapType, ...MapType[]], 'Use a picture (JPG, PNG, WebP) or a PDF'),
    }).parse(await c.req.json())
    const path = `${randomUUID()}.${TYPES[content_type]}`
    const { data, error } = await bucket().createSignedUploadUrl(path)
    if (error) throw new Error(`Storage: ${error.message}`)
    return c.json({ path, upload_url: data.signedUrl })
  })

  app.post('/routes/:code/points', async (c) => {
    const p = z.object({
      kind: z.enum(['WATER', 'AID', 'MEDICAL']), name: z.string().trim().min(1, 'Enter a name').max(100), km: z.number().min(0).max(200),
    }).parse(await c.req.json())
    const [row] = await sql`insert into route_points ${sql({ ...p, category_id: await categoryId(c.req.param('code')) })} returning id`
    return c.json(row, 201)
  })
  app.delete('/routes/points/:id', async (c) => {
    await sql`delete from route_points where id = ${uuid(c.req.param('id'))}`
    return c.json({ ok: true })
  })
  return app
}
