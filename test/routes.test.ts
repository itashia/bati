import { expect, test } from 'vitest';
import { collectRoutes, routesToSpec } from '../src/core/routes.js';

test('extracts grouped Laravel resource routes and infers controller contracts', async () => {
  const rows = await collectRoutes('test/fixtures/laravel');
  expect(rows).toHaveLength(2);
  expect(rows.find((row) => row.method === 'POST')).toMatchObject({
    path: '/api/v1/users',
    controller: 'UserController::store',
    middleware: ['api', 'auth:sanctum'],
    request: { required: ['email'] },
    response: { properties: { name: { type: 'string' } } }
  });
  expect(routesToSpec(rows, 'Fixture').paths['/api/v1/users']).toHaveProperty('post.requestBody');
});

test('extracts both Next.js routers and Express methods', async () => {
  expect((await collectRoutes('test/fixtures/next')).map(({ method, path }) => [method, path])).toEqual([['GET', '/api/users/{id}'], ['GET', '/api/status']]);
  expect(await collectRoutes('test/fixtures/express')).toContainEqual(expect.objectContaining({ method: 'GET', path: '/users/{id}' }));
});

test('extracts Fastify method arrays and Hono mounted routes', async () => {
  const rows = await collectRoutes('test/fixtures/express');
  expect(rows).toEqual(expect.arrayContaining([
    expect.objectContaining({ framework: 'fastify', method: 'HEAD', path: '/health' }),
    expect.objectContaining({ framework: 'hono', method: 'GET', path: '/people/{userId}' })
  ]));
});
