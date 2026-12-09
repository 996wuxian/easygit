import { project } from '../../services/project';
import { moduleFiles, parentDirectory, resolveProjectPath, type PackageImport } from './referencePaths';

function properties(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function exportPath(value: unknown, depth = 0): string | undefined {
  if (typeof value === 'string') return value;
  const conditions = properties(value);
  if (!conditions || depth === 8) return undefined;
  for (const name of ['import', 'browser', 'default', 'require']) {
    const path = exportPath(conditions[name], depth + 1);
    if (path) return path;
  }
}

function packageFiles(directory: string, manifest: Record<string, unknown>, subpath: string): string[] {
  const exports = manifest.exports;
  const entries = properties(exports);
  const exported = exportPath(subpath ? entries?.[`./${subpath}`] : entries?.['.'] ?? exports);
  const paths = subpath ? [exported, subpath] : [exported, manifest.module, manifest.main, 'index'];
  return [...new Set(paths.flatMap(entry => {
    if (typeof entry !== 'string') return [];
    const path = resolveProjectPath(directory, entry);
    return path?.startsWith(`${directory}/`) ? moduleFiles(path, entry.endsWith('/')) : [];
  }))];
}

export async function resolvePackageImport(repository: string, source: string, reference: PackageImport, current: () => boolean): Promise<string[]> {
  for (let folder = parentDirectory(source); current(); folder = parentDirectory(folder)) {
    const directory = `${folder ? `${folder}/` : ''}node_modules/${reference.name}`;
    try {
      const manifest = await project.readFile(repository, `${directory}/package.json`);
      if (manifest.content === null) return [];
      const metadata = properties(JSON.parse(manifest.content));
      return metadata ? packageFiles(directory, metadata, reference.subpath) : [];
    } catch {
      if (!folder) return [];
    }
  }
  return [];
}
