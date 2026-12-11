import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { discoverMockupFiles } from '../../../artifacts/mockup-sandbox/mockupDiscovery';

test('mockup discovery finds nested TSX components but excludes helpers, hidden files and cycles', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'mockup-discovery-'));
  try {
    for (const name of ['nested', '_helpers', '.hidden', 'nested/_helpers']) {
      await mkdir(path.join(directory, name), { recursive: true });
    }
    for (const name of [
      'Approval.tsx', 'nested/Review.tsx', '_Helper.tsx', '.Hidden.tsx',
      '_helpers/Helper.tsx', '.hidden/Hidden.tsx', 'nested/_helpers/Helper.tsx',
      'nested/_Helper.tsx', 'README.md', 'util.ts',
    ]) {
      await writeFile(path.join(directory, name), '');
    }
    await symlink(directory, path.join(directory, 'cycle'), 'dir');
    assert.deepEqual(await discoverMockupFiles(directory), ['Approval.tsx', 'nested/Review.tsx']);
    await rm(path.join(directory, 'Approval.tsx'));
    await writeFile(path.join(directory, 'New.tsx'), '');
    assert.deepEqual(await discoverMockupFiles(directory), ['New.tsx', 'nested/Review.tsx']);
    assert.deepEqual(await discoverMockupFiles(path.join(directory, 'missing')), []);
    await assert.rejects(discoverMockupFiles(path.join(directory, 'New.tsx')), { code: 'ENOTDIR' });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
