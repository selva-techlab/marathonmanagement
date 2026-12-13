import type { Metadata } from 'next'
import { ResetPassword } from '@/components/organiser/app'

export const metadata: Metadata = { title: 'New password' }
export default function Page() { return <ResetPassword /> }
