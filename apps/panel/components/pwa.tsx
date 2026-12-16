'use client';
import { useEffect } from 'react';
import { startInstallWatch } from '@/lib/install-app';

/** Registers the service worker (installability + offline notice) and keeps the install prompt. Skipped where service workers do not exist. */
export function PwaRegister() {
  useEffect(() => {
    startInstallWatch(); // the browser sends its install prompt once, early: keep it for the Install buttons
    if (!('serviceWorker' in navigator)) return;
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => { /* an install prompt is a nicety, never an error */ });
  }, []);
  return null;
}
