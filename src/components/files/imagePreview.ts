const imageMimes: ReadonlyMap<string, string> = new Map([
  ['png', 'image/png'], ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'], ['jfif', 'image/jpeg'],
  ['gif', 'image/gif'], ['webp', 'image/webp'], ['bmp', 'image/bmp'], ['ico', 'image/x-icon'],
  ['avif', 'image/avif'], ['svg', 'image/svg+xml'],
]);

export function imagePreviewMime(path: string): string | undefined {
  const extension = /\.([^./]+)$/.exec(path)?.[1].toLowerCase();
  return extension ? imageMimes.get(extension) : undefined;
}

export function isImageFile(path: string): boolean { return Boolean(imagePreviewMime(path)); }

export function svgPreviewUrl(content: string): string {
  const bytes = new TextEncoder().encode(content);
  const chunks: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 0x8000)));
  }
  return `data:image/svg+xml;base64,${btoa(chunks.join(''))}`;
}

export function imageSizeLabel(size: number): string {
  return size < 1024 * 1024 ? `${(size / 1024).toFixed(1)} KiB` : `${(size / (1024 * 1024)).toFixed(1)} MiB`;
}
