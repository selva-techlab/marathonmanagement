import type { Metadata } from 'next'
import { OrganiserApp } from '@/components/organiser/app'

export const metadata: Metadata = { title: 'Organiser portal' }
export default function Page() { return <OrganiserApp /> }
