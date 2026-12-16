import * as React from 'react';
import { cn } from '@/lib/utils';

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(({ className, ...p }, ref) => (
  <input ref={ref} className={cn('h-9 w-full rounded-md border border-border bg-bg px-3 text-sm text-fg placeholder:text-muted/60 focus:border-accent', className)} {...p} />
));
Input.displayName = 'Input';

export const Label = ({ className, ...p }: React.LabelHTMLAttributes<HTMLLabelElement>) => (
  <label className={cn('mb-1.5 block text-xs font-medium text-muted', className)} {...p} />
);

export const ErrorText = ({ children }: { children?: React.ReactNode }) =>
  children ? <p role="alert" className="mt-2 rounded-md border border-danger/30 bg-danger/10 px-3 py-2 text-sm text-danger">{children}</p> : null;
