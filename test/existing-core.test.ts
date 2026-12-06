import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { filterModel, roleStats, scanProject, treeRows } from '../src/core/scan.js';
import { renderSvg, toMermaid, toPng } from '../src/core/diagram.js';
import { listFiles, writeOutput } from '../src/core/files.js';
import { formatPaths, formatSource } from '../src/core/format.js';
import { infer, parseRoutes, probe } from '../src/core/probe.js';
import { apiGen, classes, fmt } from '../src/core/tasks.js';

const laravel = 'test/fixtures/laravel';
const express = 'test/fixtures/express';

test('scans file roles, class members, metadata and class relations', async () => {
  const model = await scanProject(laravel);
  expect(roleStats(model)).toContainEqual(['controller', 1]);
  expect(treeRows(model).map((row) => row.name)).toContain('UserController.php');
  const filtered = filterModel(model, 'Users');
  expect(filtered.classes.map((item) => item.name)).toContain('Users');
  expect(toMermaid(filtered)).toContain('class Users');
  expect(toPng(renderSvg(filtered), 0.3).subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
});

test('formats PHP and checks files without editing them', async () => {
  const file = path.join(laravel, 'app/Models/User.php');
  const before = await readFile(file, 'utf8');
  expect(await formatSource(before, file)).toContain('class User');
  const report = await formatPaths([file], { check: true });
  expect(report.failed).toEqual([]);
  expect(await readFile(file, 'utf8')).toBe(before);
  expect(await fmt({ paths: [file], check: true })).toMatchObject({ title: 'Format check', data: report });
});

test('supports route lists and builds an OpenAPI scaffold offline', async () => {
  expect(parseRoutes('GET /users/:id\nGET /users/:id\nPOST /users')).toEqual([
    { method: 'GET', path: '/users/{id}' },
    { method: 'POST', path: '/users' }
  ]);
  expect(infer([{ id: 1 }, { id: 2, email: null }])).toMatchObject({ type: 'array', items: { required: ['id'] } });
  const result = await probe({ base: 'http://example.test', routes: path.join(express, 'routes.txt'), offline: true });
  expect(result.results.every((row) => row.status === 'skipped')).toBe(true);
  expect(result.spec.paths['/users/{id}'].get.parameters).toHaveLength(1);
});

test('respects nested ignore rules and writes complete output files', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'bati-inventory-'));
  try {
    await writeOutput(path.join(dir, '.gitignore'), 'private/\n*.ts\n!keep.ts\n');
    await writeOutput(path.join(dir, 'src/.gitignore'), '!module.ts\n');
    await writeOutput(path.join(dir, 'src/module.ts'), 'export const value = true;\n');
    await writeOutput(path.join(dir, 'src/unused.ts'), 'export default false;\n');
    await writeOutput(path.join(dir, 'private/keep.ts'), 'export default false;\n');
    expect(await listFiles(dir, '**/*.ts')).toEqual(['src/module.ts']);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('writes generated artifacts through task entry points', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'bati-artifacts-'));
  try {
    const result = await apiGen({ spec: path.join(express, 'openapi.json'), out: path.join(dir, 'api'), split: true, zod: true });
    expect(await readFile(result.output!, 'utf8')).toContain('export * from');
    const chart = await classes({ dir: laravel, format: 'svg', out: path.join(dir, 'class-map.svg') });
    expect(await readFile(chart.output!, 'utf8')).toContain('UserController');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
