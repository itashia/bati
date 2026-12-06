import { expect, test } from 'vitest';
import { imageProtocol, previewImage, sixel } from '../src/core/preview.js';

test('detects native image terminals and falls back under unsupported transports', () => {
  expect(imageProtocol({ TERM: 'xterm-kitty' }, true)).toBe('kitty');
  expect(imageProtocol({ TERM_PROGRAM: 'iTerm.app' }, true)).toBe('iterm2');
  expect(imageProtocol({ TERM: 'xterm-sixel' }, true)).toBe('sixel');
  expect(imageProtocol({ TERM: 'xterm-kitty', TMUX: '1' }, true)).toBeUndefined();
  expect(imageProtocol({ TERM: 'xterm-kitty' }, false)).toBeUndefined();
});

test('encodes sixel pixels and preserves a fallback path', async () => {
  expect(sixel(Buffer.from([255, 0, 0, 255]), 1, 1)).toMatch(/\x1bP0;1;0q.*#48@\x1b\\$/);
  const result = await previewImage('test/fixtures/express/diagram.svg', undefined);
  expect(result.result.output).toMatch(/diagram\.svg$/);
  expect(result.sequence).toBeUndefined();
  expect((await previewImage('test/fixtures/express/diagram.svg', 'kitty')).sequence).toContain('a=T,f=100');
});
