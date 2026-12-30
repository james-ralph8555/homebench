import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"
import type { DatabaseError, ToErrorMessageFn } from './types'

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/** `1 row`, `2,000 rows` */
export function formatRowCount(count: number): string {
  return `${count.toLocaleString()} ${count === 1 ? 'row' : 'rows'}`;
}

/** `0 B`, `512 KB`, `1.5 GB` */
export function formatBytes(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const exponent = bytes < 1 ? 0 : Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const size = bytes / 1024 ** exponent;
  return `${Number(size.toFixed(size < 10 ? 1 : 0))} ${units[exponent]}`;
}

/** `4.2 ms`, `850 ms`, `3.1 s` or `2 min 5 s` */
export function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms < 10 ? ms.toFixed(1) : Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

/**
 * Converts unknown error types to consistent string messages
 * Handles Error objects, DatabaseError objects, and plain strings/objects
 */
export const toErrorMessage: ToErrorMessageFn = (error: unknown): string => {
  if (error === null || error === undefined) {
    return 'Unknown error occurred';
  }

  // Handle Error instances (including DatabaseError)
  if (error instanceof Error) {
    // If it's a DatabaseError with additional context, include it
    if ('code' in error || 'sqlState' in error) {
      const dbError = error as DatabaseError;
      let message = error.message;
      
      if (dbError.code) {
        message += ` (Code: ${dbError.code})`;
      }
      
      if (dbError.detail && dbError.detail !== error.message) {
        message += ` - ${dbError.detail}`;
      }
      
      return message;
    }
    
    return error.message || 'An error occurred';
  }

  // Handle string errors
  if (typeof error === 'string') {
    return error;
  }

  // Handle objects with message property
  if (typeof error === 'object' && error !== null) {
    if ('message' in error && typeof (error as any).message === 'string') {
      return (error as any).message;
    }
    
    // Try to stringify object errors
    try {
      return JSON.stringify(error);
    } catch {
      return '[Complex error object]';
    }
  }

  // Fallback for primitive types
  return String(error);
}

