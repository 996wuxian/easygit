export interface PackageImport { name: string; subpath: string }
export type FileReference = string[] | PackageImport;

const extensions = ['js', 'ts', 'jsx', 'tsx', 'mjs', 'cjs', 'mts', 'cts', 'vue', 'json'];
export const invalidPath = /[\\:\x00-\x1f\x7f*?"<>|]/;

export function resolveProjectPath(directory: string, path: string): string | null {
  if (!path || path.startsWith('/') || invalidPath.test(path)) return null;
  const parts = directory ? directory.split('/') : [];
  for (const part of path.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else {
      if (part.toLowerCase() === '.git' || part.endsWith('.') || part.endsWith(' ')) return null;
      parts.push(part);
    }
  }
  return parts.join('/') || null;
}

export const parentDirectory = (file: string) => file.split('/').slice(0, -1).join('/');

export function moduleFiles(path: string, directoryOnly = false): string[] {
  const index = extensions.map(extension => `${path}/index.${extension}`);
  if (directoryOnly) return index;
  const extension = /\.([^./]+)$/.exec(path)?.[1].toLowerCase();
  if (extension && extensions.includes(extension)) return [path];
  return [path, ...extensions.map(extension => `${path}.${extension}`), ...index];
}
