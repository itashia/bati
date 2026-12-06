#!/usr/bin/env node
import { Command, CommanderError } from 'commander';
import { createRequire } from 'node:module';
import { loadConfig, pluginCommands } from './core/config.js';
import type { TaskResult } from './core/types.js';

const { version } = createRequire(import.meta.url)('../package.json') as { version: string };
const json = process.argv.includes('--json');
const program = new Command('bati')
  .description('Terminal toolkit for API types, formatting, class maps and AI context')
  .version(version)
  .option('--json', 'emit machine-readable output')
  .exitOverride()
  .configureOutput({ writeErr: (message) => { if (!json) process.stderr.write(message); } });

function show(result: TaskResult) {
  process.exitCode = result.exitCode ?? 0;
  if (json) console.log(JSON.stringify(result));
  else console.log([result.title, ...result.lines.map((line) => '  ' + line)].join('\n'));
}

program.action(async () => {
  const config = await loadConfig();
  if (json) return show({ title: 'bati commands', lines: program.commands.map((command) => command.name()) });
  const [{ createElement }, { render }, { App }] = await Promise.all([import('react'), import('ink'), import('./ui/App.js')]);
  render(createElement(App, { config }));
});

const api = program.command('api').description('API tooling');
api.command('gen <spec>')
  .description('Generate TypeScript types and a typed client from OpenAPI')
  .option('-o, --out <file>', 'output file')
  .option('--types-only', 'skip the client')
  .option('--base-url <url>', 'override the default base URL')
  .option('--zod', 'generate Zod validators')
  .option('--query', 'generate TanStack Query hooks')
  .option('--split', 'emit separate files in the output directory')
  .option('--watch', 'regenerate when a local spec changes')
  .action(async (spec, options) => {
    const { apiGen } = await import('./core/tasks.js');
    const run = () => apiGen({ spec, ...options });
    if (options.watch && /^https?:\/\//i.test(spec)) throw new Error('Watch mode requires a local specification');
    show(await run());
    if (options.watch) (await import('./core/api.js')).watchSpec(spec, run, show);
  });

api.command('diff <old> <next>').description('Compare OpenAPI specifications')
  .option('-o, --out <file>', 'report file')
  .option('-f, --format <format>', 'markdown | json')
  .action(async (old, next, options) => show(await (await import('./core/api.js')).apiDiff({ old, next, ...options })));

api.command('mock <spec>').description('Run a local mock server')
  .option('-p, --port <port>', 'local port', '4010')
  .action(async (spec, options) => show((await (await import('./core/api.js')).startMock({ spec, port: Number(options.port) })).result));

api.command('probe')
  .description('Build a client from a base URL and a routes file')
  .requiredOption('-b, --base <url>', 'base API URL')
  .requiredOption('-r, --routes <file>', 'routes.json, routes.txt or sitemap.xml')
  .option('-o, --out <file>', 'output file')
  .option('-H, --header <header...>', 'extra request headers')
  .option('--offline', 'scaffold without calling the API')
  .option('--types-only', 'skip the client')
  .action(async (options) => show(await (await import('./core/tasks.js')).apiProbe({ ...options, headers: options.header })));

program.command('fmt [paths...]').description('Format TS, JS, PHP and other source files')
  .option('--check', 'report formatting changes without writing')
  .action(async (paths, options) => show(await (await import('./core/tasks.js')).fmt({ paths, ...options })));

program.command('classes [dir]').description('Render an object model')
  .option('-f, --format <format>', 'png | svg | mermaid | json', 'png')
  .option('-o, --out <file>', 'output file')
  .option('--filter <text>', 'match classes and include their neighbours')
  .action(async (dir = '.', options) => show(await (await import('./core/tasks.js')).classes({ dir, ...options })));

program.command('map [dir]').description('Print the project tree with file roles')
  .action(async (dir = '.') => {
    const { scanProject, treeRows, roleStats } = await import('./core/scan.js');
    const model = await scanProject(dir);
    if (json) console.log(JSON.stringify(model));
    else show({ title: 'Project map', lines: [
      ...treeRows(model).map((row) => row.prefix + row.name + (row.role ? ` ‹${row.role}›` : '') + (row.meta ? ' ' + row.meta : '')),
      '',
      roleStats(model).map(([role, count]) => `${role} ${count}`).join(' · ')
    ] });
  });

const mcp = program.command('mcp [dir]').description('Serve project information over MCP stdio')
  .option('--watch', 'invalidate project caches on file changes')
  .option('--print-config', 'print a client configuration snippet')
  .action(async (dir = '.', options) => {
    if (options.printConfig || json) {
      const { mcpConfig } = await import('./core/mcp-install.js');
      console.log(JSON.stringify(mcpConfig(dir, options.watch), null, 2));
    } else await (await import('./core/mcp.js')).startMcp(dir, options.watch);
  });

mcp.command('install [project]').description('Install a project server in MCP client settings')
  .option('--client <client>', 'claude-desktop | claude-code | cursor')
  .option('-o, --out <file>', 'alternate configuration path for one client')
  .option('--replace', 'replace a different bati configuration')
  .option('--dry-run', 'show the destination and server configuration')
  .action(async (dir = '.', options) => show(await (await import('./core/mcp-install.js')).installMcp({ dir, ...options, watch: mcp.opts().watch })));

program.command('pack [dir]').description('Pack repository context for AI')
  .option('--budget <tokens>', 'maximum token budget')
  .option('-f, --format <format>', 'xml | markdown', 'xml')
  .option('-o, --out <file>', 'output file')
  .option('--guides', 'write CLAUDE.md and AGENTS.md')
  .action(async (dir = '.', options) => show(await (await import('./core/pack.js')).pack({
    dir, ...options, budget: options.budget === undefined ? undefined : Number(options.budget)
  })));

program.command('deps [dir]').description('Analyze file-level imports')
  .option('-f, --format <format>', 'svg | png | html | json')
  .option('-o, --out <file>', 'output file')
  .option('--check', 'fail if circular dependencies exist')
  .action(async (dir = '.', options) => show(await (await import('./core/deps.js')).deps({ dir, ...options })));

program.command('routes [dir]').description('Extract framework routes')
  .option('--openapi', 'export an OpenAPI skeleton')
  .option('-o, --out <file>', 'output file')
  .action(async (dir = '.', options) => show(await (await import('./core/routes.js')).routes({ dir, ...options })));

program.command('db [dir]').description('Extract and render database schemas')
  .option('-f, --format <format>', 'svg | png | mermaid | json | types | eloquent', 'svg')
  .option('-o, --out <file>', 'output file')
  .action(async (dir = '.', options) => show(await (await import('./core/db.js')).db({ dir, ...options })));

program.command('preview <file>').description('Show a diagram in a supported terminal')
  .action(async (file) => {
    const { imageProtocol, previewImage } = await import('./core/preview.js');
    const protocol = imageProtocol(process.env, !json && !!process.stdout.isTTY);
    const { result, sequence } = await previewImage(file, protocol, process.stdout.columns);
    if (sequence) process.stdout.write(sequence + '\n');
    show(result);
  });

program.command('dashboard [dir]').description('Summarize live project statistics')
  .action(async (dir = '.') => show(await (await import('./core/dashboard.js')).projectDashboard(dir)));
program.command('search <query> [dir]').description('Search project files, classes, routes and endpoints')
  .action(async (query, dir = '.') => show(await (await import('./core/dashboard.js')).projectSearch(query, dir)));
program.command('recent [dir]').description('List recent projects or remember a directory')
  .action(async (dir) => {
    const { recentProjects, rememberProject } = await import('./core/dashboard.js');
    const projects = dir ? await rememberProject(dir) : await recentProjects();
    show({ title: 'Recent projects', lines: projects, data: projects });
  });

program.command('doctor [dir]').description('Check repository health')
  .option('--offline', 'skip registry reports')
  .option('--env-schema', 'generate a typed environment schema')
  .option('-o, --out <file>', 'environment schema output file')
  .option('--check', 'fail on errors or unavailable audits')
  .action(async (dir = '.', options) => show(await (await import('./core/doctor.js')).doctor({ dir, ...options })));

program.command('config [dir]').description('Inspect resolved project configuration')
  .action(async (dir = '.') => {
    const config = await loadConfig(dir);
    show({ title: 'Project configuration', lines: pluginCommands(config).map((command) => command.name), data: config });
  });

try {
  const hasPluginCandidate = process.argv.slice(2).some((arg) => !arg.startsWith('-')) &&
    !program.commands.some((command) => process.argv[2] === command.name());
  if (hasPluginCandidate || process.argv.includes('--help') || process.argv.length <= 3) {
    for (const command of pluginCommands(await loadConfig())) {
      if (program.commands.some((builtIn) => builtIn.name() === command.name)) throw new Error(`Plugin command conflicts with built-in: ${command.name}`);
      program.command(`${command.name} [args...]`).description(command.description)
        .action(async (args) => show(await command.run({ root: process.cwd() }, args)));
    }
  }
  await program.parseAsync(process.argv);
} catch (error) {
  if (!(error instanceof CommanderError) || error.exitCode) {
    const message = error instanceof Error ? error.message : String(error);
    process.exitCode = error instanceof CommanderError ? 2 : 1;
    if (json) console.log(JSON.stringify({ error: message, exitCode: process.exitCode }));
    else if (!(error instanceof CommanderError)) console.error(message);
  }
}
