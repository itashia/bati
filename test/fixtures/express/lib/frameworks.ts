import fastify from 'fastify';
import { Hono } from 'hono';

const server = fastify();
const api = new Hono();
const users = new Hono();
server.route({ method: ['GET', 'HEAD'], url: '/health', handler: () => 'ok' });
users.get('/:userId', (context) => context.text('ok'));
api.route('/people', users);
