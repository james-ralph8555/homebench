/**
 * Browsers may delete the data of a site when the disk is full, unless they
 * agreed to keep it. All of the user's work is in that data.
 */

const ASKED_KEY = 'askedForPersistentStorage';

export async function isStorageProtected(): Promise<boolean> {
  return (await navigator.storage?.persisted?.()) ?? false;
}

/** Ask the browser to keep the data. It may ask the user in turn, or decide by itself. */
export async function protectStorage(): Promise<boolean> {
  if (await isStorageProtected()) return true;
  localStorage.setItem(ASKED_KEY, 'true');
  return (await navigator.storage?.persist?.()) ?? false;
}

/** Like `protectStorage`, without bothering anyone twice. Chromium decides silently, and may change its mind. */
export async function protectStorageQuietly(): Promise<void> {
  const isSilent = 'userAgentData' in navigator;
  if (isSilent || localStorage.getItem(ASKED_KEY) === null) await protectStorage();
}
