import type { ReactNode } from 'react'

type Tone = 'ok' | 'bad' | 'warn' | 'plain'
const NOTICE: Record<Tone, string> = {
  ok: 'border-ink bg-card', bad: 'border-alarm bg-alarm-bg', warn: 'border-acc bg-caution-bg', plain: 'border-line bg-card',
}
const TAG: Record<Tone, string> = { ok: 'bg-ink text-paper', bad: 'bg-alarm-bg text-alarm', warn: 'bg-caution-bg text-caution', plain: 'bg-line' }

export const Labelled = ({ label, children }: { label: string; children: ReactNode }) =>
  <label className="block"><span className="mb-1 block font-semibold">{label}</span>{children}</label>

export const Notice = ({ tone, children }: { tone: Tone; children: ReactNode }) =>
  <div role={tone === 'bad' ? 'alert' : 'status'} className={`my-3 rounded-lg border-l-4 px-4 py-3 ${NOTICE[tone]}`}>{children}</div>

export const Tag = ({ tone, children }: { tone: Tone; children: ReactNode }) =>
  <span className={`inline-block rounded px-2 py-0.5 font-sans text-sm leading-normal font-semibold whitespace-nowrap ${TAG[tone]}`}>{children}</span>

/** Red bar across the top of every staff screen. */
export const TopBar = ({ title, children }: { title: string; children?: ReactNode }) => (
  <header className="border-b-[3px] border-acc bg-track text-white">
    <div className="mx-auto flex min-h-15 max-w-7xl flex-wrap items-center gap-x-3 px-4 py-2">
      <img src="/icon.svg" alt="" width={36} height={36} />
      <h1 className="flex-1 text-2xl">{title}</h1>
      {children}
    </div>
  </header>
)
