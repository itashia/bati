import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { expect, test } from 'vitest';
import { createMcp } from '../src/core/mcp.js';
import { installMcp } from '../src/core/mcp-install.js';

test('serves dependency impact and enumerates file outline resources', async () => {
  const { server } = await createMcp('test/fixtures/express');
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'fixture', version: '1' });
  try {
    await server.connect(a);
    await client.connect(b);
    const value = await client.callTool({ name: 'impact_of_change', arguments: { target: 'lib/a.ts' } });
    expect(value).toMatchObject({ content: [{ text: expect.stringContaining('lib/b.ts') }] });
    const resource = (await client.listResources()).resources.find((item) => item.name === 'index.ts');
    expect(resource).toBeDefined();
    expect((await client.readResource({ uri: resource!.uri })).contents[0]).toHaveProperty('text', expect.stringContaining('index.ts'));
  } finally {
    await client.close();
    await server.close();
  }
});

test('merges MCP settings, backs them up and leaves repeated installs idempotent', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'bati-mcp-'));
  const out = path.join(dir, 'config.json');
  try {
    const original = JSON.stringify({ mcpServers: { other: { command: 'other' } }, flag: true });
    await writeFile(out, original);
    const options = { dir, client: 'cursor', out, watch: true };
    const installed = await installMcp(options);
    const [result] = installed.data as { backup: string }[];
    expect(await readFile(result.backup, 'utf8')).toBe(original);
    expect(JSON.parse(await readFile(out, 'utf8'))).toMatchObject({ flag: true, mcpServers: { other: { command: 'other' }, bati: { args: ['mcp', dir, '--watch'] } } });
    expect((await installMcp(options)).lines[0]).toContain('Already configured');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
