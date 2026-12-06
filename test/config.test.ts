import { expect, test } from 'vitest';
import { loadConfig, pluginCommands } from '../src/core/config.js';

test('loads a typed config and registers plugin commands', async () => {
  const config = await loadConfig('test/fixtures/express');
  expect(config.ignore).toEqual(['scratch/**']);
  expect(config.theme.primary).toBe('#123456');
  expect(await pluginCommands(config)[0].run({ root: '.' }, ['argument'])).toEqual({ title: 'Echo', lines: ['argument'] });
});

test('applies defaults when no config exists', async () => {
  expect((await loadConfig('test/fixtures/next')).plugins).toEqual([]);
});
