'use client';

import { Button } from '@/components/ui/Button';

/** Shown when the whole app fails to draw, instead of an empty page. */
export default function AppError({ error, reset }: { error: Error; reset: () => void }) {
  return (
    <main className="flex min-h-[80svh] flex-col items-center justify-center gap-4 px-6 text-center">
      <div>
        <h1 className="text-lg font-semibold">HomeBench stopped working</h1>
        <p className="mt-1 text-sm text-muted-foreground">Your data and queries are saved in this browser.</p>
        <p className="mt-3 max-w-prose whitespace-pre-wrap break-words font-mono text-xs text-muted-foreground">{error.message}</p>
      </div>
      <div className="flex gap-2">
        <Button onClick={() => window.location.reload()}>Reload the page</Button>
        <Button variant="outline" onClick={reset}>Try again</Button>
      </div>
    </main>
  );
}
