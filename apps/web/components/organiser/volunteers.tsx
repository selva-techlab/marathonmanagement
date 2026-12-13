'use client'
import { VOLUNTEER_ROLES, type VolunteerRole } from '@marathon/shared'
import { Notice, Tag } from '../ui'
import { orgApi, useAction, useOrg } from './session'

interface Volunteer { id: string; full_name: string; phone: string; role: VolunteerRole; status: 'PENDING' | 'APPROVED' | 'REJECTED'; handovers: number }
const STATUS = { PENDING: ['Waiting', 'warn'], APPROVED: ['Approved', 'ok'], REJECTED: ['No access', 'bad'] } as const

export function Volunteers() {
  const { data, error, reload } = useOrg<{ volunteers: Volunteer[] }>('/volunteers')
  const action = useAction()
  if (error) return <Notice tone="bad">{error}</Notice>
  if (!data) return <p>Loading…</p>
  const set = (v: Volunteer, status: 'APPROVED' | 'REJECTED') => () => void action.run(async () => {
    await orgApi(`/volunteers/${v.id}`, { method: 'PATCH', body: { status } })
    await reload()
  })
  return (
    <section className="panel overflow-x-auto">
      <h2 className="text-2xl">Scanner volunteers</h2>
      <p className="mb-3 text-muted">They sign up by phone number and scan passes at the kit counter, also without internet. Approve them here.</p>
      {action.error && <Notice tone="bad">{action.error}</Notice>}
      {data.volunteers.length ? (
        <table className="w-full min-w-[42rem]">
          <thead><tr className="border-b border-ink text-left"><th className="py-2">Name</th><th>Phone</th><th>Role</th><th className="text-right">Handovers</th><th className="pl-4">Status</th><th /></tr></thead>
          <tbody>
            {data.volunteers.map((v) => (
              <tr key={v.id} className="border-b border-line">
                <td className="py-2 pr-3 font-semibold">{v.full_name}</td>
                <td className="pr-3"><a className="text-link underline" href={`tel:+91${v.phone}`}>{v.phone}</a></td>
                <td className="pr-3">{VOLUNTEER_ROLES[v.role]}</td>
                <td className="text-right tabular-nums">{v.handovers}</td>
                <td className="pl-4"><Tag tone={STATUS[v.status][1]}>{STATUS[v.status][0]}</Tag></td>
                <td className="space-x-2 py-1 text-right whitespace-nowrap">
                  {v.status !== 'APPROVED' && <button className="btn btn-small" disabled={action.busy} onClick={set(v, 'APPROVED')}>Approve</button>}
                  {v.status !== 'REJECTED' && <button className="btn-plain btn-small" disabled={action.busy} onClick={set(v, 'REJECTED')}>{v.status === 'PENDING' ? 'Decline' : 'Remove access'}</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : <p>No one has registered yet. Share the <a className="font-semibold text-link underline" href="/volunteer">volunteer form</a> with your team.</p>}
    </section>
  )
}
