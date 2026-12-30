'use client';

import { useEffect, useState } from 'react';

/** Memory a 32-bit WebAssembly module can address */
const WASM_LIMIT_BYTES = 4 * 1024 * 1024 * 1024;

export interface MemoryUsage {
  used: number;
  limit: number;
  /** 0 to 100 */
  percentage: number;
}

/** JavaScript heap use, refreshed every 2 seconds; null where the browser does not report it (only Chromium does). */
export function useMemoryUsage(): MemoryUsage | null {
  const [usage, setUsage] = useState<MemoryUsage | null>(null);

  useEffect(() => {
    // Non-standard, so missing from the DOM types
    const { memory } = performance as Performance & { memory?: { usedJSHeapSize: number } };
    if (!memory) return;
    const update = () => {
      const used = memory.usedJSHeapSize;
      setUsage({ used, limit: WASM_LIMIT_BYTES, percentage: Math.min((used / WASM_LIMIT_BYTES) * 100, 100) });
    };
    update();
    const interval = setInterval(update, 2000);
    return () => clearInterval(interval);
  }, []);

  return usage;
}
