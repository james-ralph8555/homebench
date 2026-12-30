// Set up globals and polyfills for tests
import 'fake-indexeddb/auto';

// Node has storage globals of its own, which hide those of jsdom and do nothing without a file
const { jsdom } = globalThis as { jsdom?: { window: Window } };
if (jsdom) {
  for (const name of ['localStorage', 'sessionStorage'] as const) {
    Object.defineProperty(globalThis, name, { value: jsdom.window[name], configurable: true, writable: true });
  }
}

// Some browser APIs are not implemented in jsdom. Provide minimal stubs.
if (typeof URL.createObjectURL !== 'function') {
  // @ts-ignore
  URL.createObjectURL = () => 'blob:mock-url';
}

if (typeof URL.revokeObjectURL !== 'function') {
  // @ts-ignore
  URL.revokeObjectURL = () => {};
}

// Ensure navigator exists with reasonable defaults
Object.defineProperty(globalThis, 'navigator', {
  value: globalThis.navigator || {
    hardwareConcurrency: 4,
  },
  writable: true,
});

