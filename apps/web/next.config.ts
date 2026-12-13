import type { NextConfig } from 'next'

const config: NextConfig = {
  transpilePackages: ['@marathon/shared'],
  poweredByHeader: false,
  // One-service hosting: the browser calls /api on this website and Next.js passes it to the API process.
  async rewrites() {
    if (!process.env.NEXT_PUBLIC_API_URL?.startsWith('/')) return []
    return [{ source: '/api/:path*', destination: `${process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:8787'}/:path*` }]
  },
  async redirects() { return [{ source: '/admin', destination: '/organiser', permanent: false }] }, // the old address
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
          // Pass and order links are secrets; never leak them to other sites.
          { key: 'Referrer-Policy', value: 'same-origin' },
          { key: 'Permissions-Policy', value: 'camera=(self), microphone=(), geolocation=()' },
        ],
      },
      { source: '/lite/:file*', headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }] },
      { source: '/fonts/:file*', headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }] },
      { source: '/sw.js', headers: [{ key: 'Cache-Control', value: 'no-cache' }, { key: 'Service-Worker-Allowed', value: '/volunteer/' }] },
    ]
  },
}
export default config
