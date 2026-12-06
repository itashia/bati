import { constants } from 'node:fs';
import { lstat, mkdir, open, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, platform } from 'node:os';
import path from 'node:path';
import { configuredOutput, loadConfig } from './config.js';
import { writeOutput } from './files.js';
import type { TaskResult } from './types.js';

export const mcpConfig = (dir: string, watch = false) => ({
  mcpServers: { bati: { command: 'bati', args: ['mcp', path.resolve(dir), ...(watch ? ['--watch'] : [])] } }
});

export const mcpClients = ['claude-desktop', 'claude-code', 'cursor'] as const;
type Client = typeof mcpClients[number];

function configPath(client: Client, root: string) {
  if (client === 'claude-code') return path.join(root, '.mcp.json');
  if (client === 'cursor') return path.join(root, '.cursor', 'mcp.json');
  const home = homedir();
  if (platform() === 'darwin') return path.join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
  if (platform() === 'win32') return path.join(process.env.APPDATA ?? path.join(home, 'AppData', 'Roaming'), 'Claude', 'claude_desktop_config.json');
  return path.join(process.env.XDG_CONFIG_HOME ?? path.join(home, '.config'), 'Claude', 'claude_desktop_config.json');
}

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

export function mergeMcpConfig(contents: string | undefined, entry: ReturnType<typeof mcpConfig>['mcpServers']['bati'], replace = false) {
  const value: unknown = contents === undefined ? {} : JSON.parse(contents);
  if (!object(value) || ('mcpServers' in value && !object(value.mcpServers))) throw new Error('Expected an MCP configuration JSON object');
  const servers = value.mcpServers as Record<string, unknown> | undefined;
  const current = servers?.bati;
  if (object(current) && current.command === entry.command && JSON.stringify(current.args) === JSON.stringify(entry.args)) return undefined;
  if (current !== undefined && !replace) throw new Error('A different bati server already exists. Use --replace to replace it.');
  return JSON.stringify({ ...value, mcpServers: { ...servers, bati: entry } }, null, 2) + '\n';
}

export async function installMcp(options: { dir: string; client?: string; out?: string; watch?: boolean; replace?: boolean; dryRun?: boolean }): Promise<TaskResult> {
  const root = path.resolve(options.dir);
  if (!(await stat(root)).isDirectory()) throw new Error(`Not a project directory: ${root}`);
  const clients = options.client ? [options.client as Client] : [...mcpClients];
  if (clients.some((client) => !mcpClients.includes(client))) throw new Error(`Client must be ${mcpClients.join(', ')}`);
  if (options.out && clients.length !== 1) throw new Error('--out requires a single client');
  const config = await loadConfig(root);
  const entry = mcpConfig(root, options.watch).mcpServers.bati;
  const targets = clients.map((client) => ({ client, file: config.outputs[`mcp-${client}`] || options.out ?
    configuredOutput(root, config, `mcp-${client}`, configPath(client, root), options.out) : configPath(client, root) }));
  if (options.dryRun) return { title: 'MCP installation plan', lines: targets.map(({ client, file }) => `${client} · ${file}`), data: { targets, entry } };
  const handles: Array<{ file: string; handle: Awaited<ReturnType<typeof open>> }> = [];
  const settings: Array<{ client: Client; file: string; previous?: string; next?: string }> = [];
  try {
    for (const { client, file: target } of targets.sort((a, b) => a.file.localeCompare(b.file))) {
      const parent = path.dirname(target);
      await mkdir(parent, { recursive: true, mode: 0o700 });
      const file = path.join(await realpath(parent), path.basename(target));
      const lock = file + '.bati.lock';
      const handle = await open(lock, 'wx', 0o600);
      handles.push({ file: lock, handle });
      let previous: string | undefined;
      try {
        const metadata = await lstat(file);
        if (!metadata.isFile()) throw new Error(`MCP configuration must be a regular file: ${file}`);
        const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
        try { previous = await handle.readFile('utf8'); }
        finally { await handle.close(); }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      settings.push({ client, file, previous, next: mergeMcpConfig(previous, entry, options.replace) });
    }
    const datetime = new Date().toISOString().replace(/[:.]/g, '-');
    const changed = [];
    for (const { client, file, previous, next } of settings) {
      let backup: string | undefined;
      if (next !== undefined) {
        if (previous !== undefined) {
          backup = file + '.bati-' + datetime + '.bak';
          await writeFile(backup, previous, { mode: 0o600, flag: 'wx' });
        }
        await writeOutput(file, next, 0o600);
      }
      changed.push({ client, file, updated: next !== undefined, backup });
    }
    return { title: 'MCP configuration', lines: changed.flatMap((item) => [`${item.updated ? 'Updated' : 'Already configured'} · ${item.file}`, ...(item.backup ? [`Backup · ${item.backup}`] : [])]), data: changed };
  } finally {
    await Promise.all(handles.map(async ({ file, handle }) => {
      try { await handle.close(); }
      finally { await rm(file, { force: true }); }
    }));
  }
}
