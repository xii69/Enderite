import { NextRequest, NextResponse } from 'next/server';

// Content Security Policy. Scripts run only from the panel itself, and an inline one only with the random value made
// here for this request (Next puts it on its own bootstrap scripts, the layout on the theme script), so markup that is
// somehow injected into a page cannot run. Everything else comes from the panel's own origin: 'self' covers the console
// WebSocket too. Styles keep 'unsafe-inline' because React and the code editor set style attributes.
export function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString('base64');
  const dev = process.env.NODE_ENV === 'development';
  const csp = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}'${dev ? " 'unsafe-eval'" : ''}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src 'self'${dev ? ' ws:' : ''}`,
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
  ].join('; ');

  const headers = new Headers(request.headers);
  headers.set('x-nonce', nonce);
  headers.set('Content-Security-Policy', csp); // Next reads the nonce from here while rendering
  const response = NextResponse.next({ request: { headers } });
  response.headers.set('Content-Security-Policy', csp);
  return response;
}

// Not /api: those requests are passed straight to the API (which sends its own headers), uploads included.
export const config = { matcher: ['/((?!api/|_next/static/).*)'] };
