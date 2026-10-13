import { readdir } from 'node:fs/promises';
import path from 'node:path';

/**
 * Discover preview components without a glob parser. Hidden entries and
 * underscore-prefixed helpers are excluded, as with the previous glob.
 * Symlinks are not followed, so a directory cycle cannot cause recursion.
 */
export async function discoverMockupFiles(directory: string): Promise<string[]> {
  async function walk(relative: string): Promise<string[]> {
    let entries;
    try {
      entries = await readdir(path.join(directory, relative), { withFileTypes: true });
    } catch (error) {
      if (relative === '' && (error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }

    const files: string[] = [];
    for (const entry of entries) {
      if (entry.name.startsWith('_') || entry.name.startsWith('.')) continue;
      const file = path.posix.join(relative, entry.name);
      if (entry.isDirectory()) files.push(...await walk(file));
      else if (entry.isFile() && entry.name.endsWith('.tsx')) files.push(file);
    }
    return files;
  }

  return (await walk('')).sort();
}
