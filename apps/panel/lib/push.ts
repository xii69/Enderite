/** Converts the VAPID public key (base64url) into the bytes `PushManager.subscribe` wants. */
export function urlBase64ToUint8Array(b64: string): Uint8Array<ArrayBuffer> {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export type PushSupport = 'ok' | 'unsupported' | 'blocked';
/** Whether this browser can do Web Push at all, and whether the user has blocked notifications for this site. */
export function pushSupport(env: { serviceWorker?: unknown; PushManager?: unknown; Notification?: { permission: string } | undefined }): PushSupport {
  if (!env.serviceWorker || !env.PushManager || !env.Notification) return 'unsupported';
  return env.Notification.permission === 'denied' ? 'blocked' : 'ok';
}
