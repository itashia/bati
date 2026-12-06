import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { fuzzyFind, projectSearch, recentProjects, rememberProject } from '../src/core/dashboard.js';

test('ranks direct matches and searches routes and OpenAPI endpoints', async () => {
  expect(fuzzyFind('users', ['use routes', 'users.ts'], (value) => value)).toEqual(['users.ts', 'use routes']);
  const result = await projectSearch('GET /users', 'test/fixtures/express');
  expect(result.data).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'route' }), expect.objectContaining({ kind: 'endpoint' })]));
});

test('persists and deduplicates recent project paths', async () => {
  const temp = await mkdtemp(path.join(tmpdir(), 'bati-recent-'));
  const file = path.join(temp, 'projects.json');
  try {
    await rememberProject('test/fixtures/next', file);
    await rememberProject('test/fixtures/express', file);
    await rememberProject('test/fixtures/next', file);
    expect(await recentProjects(file)).toEqual(['next', 'express'].map((name) => path.resolve('test/fixtures', name)));
  } finally { await rm(temp, { recursive: true, force: true }); }
});
