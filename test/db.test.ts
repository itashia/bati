import { expect, test } from 'vitest';
import { collectSchema, schemaText } from '../src/core/db.js';

test('extracts Laravel migration columns and relationships', async () => {
  const { tables } = await collectSchema('test/fixtures/laravel');
  expect(tables.find((table) => table.name === 'profiles')?.foreignKeys).toEqual([{ columns: ['user_id'], table: 'users', references: ['id'] }]);
  expect(schemaText(tables, 'types')).toContain('"bio": string | null');
});

test('maps Prisma relations to physical table and column names', async () => {
  const { tables } = await collectSchema('test/fixtures/next');
  expect(tables.find((table) => table.name === 'Post')?.foreignKeys[0]).toEqual({ columns: ['user_id'], table: 'users', references: ['id'] });
});

test('reads SQL DDL and resolves Drizzle references', async () => {
  const { tables } = await collectSchema('test/fixtures/express');
  expect(tables.find((table) => table.name === 'members')?.columns).toContainEqual(expect.objectContaining({ name: 'active', default: 'true' }));
  expect(tables.find((table) => table.name === 'staff')?.foreignKeys[0]).toEqual({ columns: ['team_id'], table: 'teams', references: ['id'] });
});
