import { expect, test } from 'vitest';
import { compareSpecs, mockResponses } from '../src/core/api.js';
import { generate, loadSpec } from '../src/core/openapi.js';

const fixture = 'test/fixtures/express/openapi.json';

test('classifies removed operations and added optional output fields', async () => {
  const old = await loadSpec(fixture);
  expect(compareSpecs(old, { paths: {} })).toEqual([{ operation: 'GET /users/{id}', message: 'Operation removed', breaking: true }]);
  const next = structuredClone(old);
  next.components.schemas.User.properties.name = { type: 'string' };
  expect(compareSpecs(old, next)).toEqual([expect.objectContaining({ breaking: false })]);
});

test('generates split types, client, Zod schemas and Query hooks', async () => {
  const result = await generate(await loadSpec(fixture), { zod: true, query: true });
  expect(result.parts['schemas.ts']).toContain('z.string().email()');
  expect(result.parts['query.ts']).toContain('useGetUser');
  expect(result.parts['index.ts']).toContain('./client.js');
});

test('matches mock routes and generates realistic responses', async () => {
  const mock = mockResponses(await loadSpec(fixture));
  const result = mock.respond('GET', '/users/42');
  expect(result.status).toBe(200);
  expect(JSON.parse(result.payload!)).toEqual({ email: 'alex.rivera@example.test' });
  expect(mock.respond('GET', '/unknown').status).toBe(404);
});
