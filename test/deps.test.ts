import { expect, test } from 'vitest';
import { analyzeDeps, deps } from '../src/core/deps.js';
import { dependencyGraphic } from '../src/core/graph-view.js';

test('resolves TS aliases and ESM extensions, and identifies cyclic groups and unused exports', async () => {
  const dir = 'test/fixtures/express';
  const graph = await analyzeDeps(dir);
  expect(graph.cycles).toEqual([['lib/a.ts', 'lib/b.ts']]);
  expect(graph.unusedExports).toContainEqual({ file: 'lib/a.ts', name: 'unused' });
  expect(graph.files.some((file) => file.path === 'private.ts')).toBe(false);
  expect((await deps({ dir, check: true })).exitCode).toBe(1);
  expect(await dependencyGraphic(graph, 'html')).toContain('Search files');
});

test('resolves Composer PSR-4 imports', async () => {
  const graph = await analyzeDeps('test/fixtures/laravel');
  expect(graph.edges).toContainEqual(expect.objectContaining({ from: 'app/Services/Users.php', to: 'app/Models/User.php' }));
});
