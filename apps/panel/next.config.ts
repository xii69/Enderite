import type { NextConfig } from 'next';

// The browser only ever talks to the panel origin; /api/v1/* is proxied to the API so the session cookie is
// same-origin (SameSite=Strict) and the API's CSRF/Origin checks see the panel origin.
const API_URL = process.env.API_URL ?? 'http://127.0.0.1:4000';

const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  transpilePackages: ['@enderite/shared'],
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${API_URL}/api/:path*` }];
  },
  async headers() {
    return [{
      source: '/(.*)',
      headers: [
        { key: 'X-Frame-Options', value: 'DENY' },
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'Referrer-Policy', value: 'same-origin' },
        { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=()' },
        // Everything the panel loads comes from its own origin (Monaco is self-hosted); only images may come from elsewhere
        // (plugin icons from the repositories). Inline scripts stay allowed because Next's bootstrap needs them without a
        // nonce middleware, but nothing can be loaded from, or sent to, another origin.
        { key: 'Content-Security-Policy', value: "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self' ws: wss:; worker-src 'self' blob:; manifest-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'" },
      ],
    }];
  },
};
export default config;
