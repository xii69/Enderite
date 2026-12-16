'use client';
import { AuthProvider } from '@/components/auth-provider';
import { DialogProvider } from '@/components/ui/dialogs';
import { Shell } from '@/components/shell';

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return <AuthProvider><DialogProvider><Shell>{children}</Shell></DialogProvider></AuthProvider>;
}
