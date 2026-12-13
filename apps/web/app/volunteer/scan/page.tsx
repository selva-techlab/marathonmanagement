import type { Metadata } from 'next'
import { ExpoApp } from '@/components/expo-app'

export const metadata: Metadata = { title: 'Expo scanner', manifest: '/expo.webmanifest' }
export default function Page() { return <ExpoApp /> }
