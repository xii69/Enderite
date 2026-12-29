import type { Metadata, Viewport } from 'next';
import { headers } from 'next/headers';
import './globals.css';
import { PwaRegister } from '@/components/pwa';
import { AppearanceProvider } from '@/components/appearance-provider';
import { INIT_SCRIPT } from '@/lib/display';

export const metadata: Metadata = {
  title: 'Enderite', description: 'Minecraft server management',
  applicationName: 'Enderite',
  appleWebApp: { capable: true, title: 'Enderite', statusBarStyle: 'black-translucent' },
  icons: { icon: [{ url: '/icons/icon.svg', type: 'image/svg+xml' }, { url: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' }], apple: [{ url: '/icons/apple-touch-icon.png', sizes: '180x180' }] },
};
// viewport-fit=cover lets the layout reach under the notch; the safe-area padding in globals.css keeps controls clear of it.
export const viewport: Viewport = { width: 'device-width', initialScale: 1, viewportFit: 'cover', themeColor: '#0b0b0d' };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Reading the request makes every page render per request, which the script nonce from proxy.ts needs.
  const nonce = (await headers()).get('x-nonce') ?? undefined;
  return (
    <html lang="en" suppressHydrationWarning>
      <head><script nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: INIT_SCRIPT }} /></head>
      <body className="min-h-screen"><AppearanceProvider>{children}</AppearanceProvider><PwaRegister /></body>
    </html>
  );
}
