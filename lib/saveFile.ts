/** Hands files to the browser, which saves them where the user keeps downloads. */

export function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  saveUrl(url, fileName);
  // The browser may start reading only after the click was handled
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Save what an address on this page stands for, such as a data URL. */
export function saveUrl(url: string, fileName: string): void {
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
}
