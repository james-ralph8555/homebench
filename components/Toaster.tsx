'use client';

import React, { useSyncExternalStore } from 'react';
import * as ToastPrimitive from '@radix-ui/react-toast';
import { CircleAlert, CircleCheck, X } from 'lucide-react';
import { buttonVariants } from '@/components/ui/Button';
import { dismissToast, getToasts, subscribeToToasts, type Toast } from '@/lib/toast';
import { cn } from '@/lib/utils';

const NO_TOASTS: readonly Toast[] = [];

/** Renders notifications raised with `toast()` above the status bar. */
export const Toaster: React.FC = () => {
  const toasts = useSyncExternalStore(subscribeToToasts, getToasts, () => NO_TOASTS);

  return (
    <ToastPrimitive.Provider duration={6000} swipeDirection="right">
      {toasts.map(({ id, title, description, variant, action }) => (
        <ToastPrimitive.Root
          key={id}
          // Errors stay until dismissed
          duration={variant === 'error' ? Infinity : undefined}
          onOpenChange={(open) => { if (!open) dismissToast(id); }}
          className="flex items-start gap-3 rounded-md border bg-popover p-3 text-popover-foreground shadow-lg data-[state=open]:animate-in data-[state=open]:slide-in-from-bottom-2"
        >
          {variant === 'success' && <CircleCheck className="mt-0.5 h-4 w-4 shrink-0 text-green-600 dark:text-green-400" />}
          {variant === 'error' && <CircleAlert className="mt-0.5 h-4 w-4 shrink-0 text-red-600 dark:text-red-400" />}
          <div className="min-w-0 flex-1">
            <ToastPrimitive.Title className="break-words text-sm font-medium">{title}</ToastPrimitive.Title>
            {description && (
              <ToastPrimitive.Description className="mt-0.5 max-h-40 overflow-y-auto whitespace-pre-line break-words text-xs text-muted-foreground">
                {description}
              </ToastPrimitive.Description>
            )}
          </div>
          {action && (
            <ToastPrimitive.Action
              altText={action.label}
              onClick={action.onClick}
              className={cn(buttonVariants({ variant: 'outline', size: 'sm' }), 'h-7 px-2')}
            >
              {action.label}
            </ToastPrimitive.Action>
          )}
          <ToastPrimitive.Close aria-label="Dismiss" className="rounded-sm opacity-60 hover:opacity-100">
            <X className="h-4 w-4" />
          </ToastPrimitive.Close>
        </ToastPrimitive.Root>
      ))}
      <ToastPrimitive.Viewport className="fixed bottom-12 right-4 z-[70] flex w-[22rem] max-w-[calc(100vw-2rem)] flex-col gap-2 outline-none" />
    </ToastPrimitive.Provider>
  );
};
