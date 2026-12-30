import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { NextConfig } from 'next';

// the editor's files are served under their version (scripts/copy-monaco.mjs)
const MONACO_VERSION = (JSON.parse(readFileSync(join(process.cwd(), 'node_modules', 'monaco-editor', 'package.json'), 'utf8')) as { version: string }).version;

// The browser only ever talks to the panel origin; /api/v1/* is proxied to the API so the session cookie is
// same-origin (SameSite=Strict) and the API's CSRF/Origin checks see the panel origin.
const API_URL = process.env.API_URL ?? 'http://127.0.0.1:4000';

const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  transpilePackages: ['@enderite/shared'],
  env: { NEXT_PUBLIC_MONACO_VERSION: MONACO_VERSION },
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${API_URL}/api/:path*` }];
  },
  // The Content-Security-Policy is set per request in proxy.ts.
  async headers() {
    return [{
      source: '/(.*)',
      headers: [
        { key: 'X-Frame-Options', value: 'DENY' },
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'Referrer-Policy', value: 'same-origin' },
        { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=()' },
      ],
    },
    // without these the browser asks again for every one of these files on every visit
    { source: '/monaco/:path*', headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }] },
    { source: '/icons/:path*', headers: [{ key: 'Cache-Control', value: 'public, max-age=86400' }] },
    ];
  },
};
export default config;
