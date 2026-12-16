import type { MetadataRoute } from 'next';

// Installable on phones and desktops ("Add to home screen"). The app itself needs the network: the API holds the
// session, so there is nothing useful to show offline beyond a short explanation (see public/sw.js).
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Enderite', short_name: 'Enderite', description: 'Minecraft server management',
    lang: 'en', categories: ['utilities', 'productivity'], prefer_related_applications: false,
    id: '/', start_url: '/', scope: '/', display: 'standalone', orientation: 'any',
    background_color: '#0b0b0d', theme_color: '#0b0b0d',
    // Long-press (phone) or right-click (desktop) the installed app to jump straight to these.
    shortcuts: [
      { name: 'Servers', url: '/servers', icons: [{ src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' }] },
      { name: 'Notifications', url: '/notifications', icons: [{ src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' }] },
      { name: 'Storage', url: '/storage', icons: [{ src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' }] },
    ],
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
