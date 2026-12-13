import type { Metadata } from 'next'
import { TopBar } from '@/components/ui'
import { VolunteerForm } from '@/components/volunteer-form'

export const metadata: Metadata = { title: 'Volunteer for the marathon' }

export default function Page() {
  return (
    <><TopBar title="Volunteer with us" /><main className="mx-auto max-w-md px-4 py-8">
      <p className="mb-5 text-lg">Tell us where you would like to help. An organiser approves each volunteer before the event.</p>
      <VolunteerForm />
      <p className="mt-6">Already approved for a kit counter? <a className="font-semibold text-link underline" href="/volunteer/scan">Open the scanner</a></p>
    </main></>
  )
}
