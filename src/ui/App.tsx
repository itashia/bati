import React, { useEffect, useState } from 'react';
import { Box, Text, useApp, useInput } from 'ink';
import SelectInput from 'ink-select-input';
import { Banner } from './Banner.js';
import { Wizard, type Field } from './Wizard.js';
import { MapView } from './MapView.js';
import { apiGen, apiProbe, classes, fmt } from '../core/tasks.js';
import path from 'node:path';
import { loadConfig, pluginCommands, type BatiConfig } from '../core/config.js';

import { DashboardStats, Palette, useDashboard, type MenuItem } from './Dashboard.js';
import { ThemeContext, useTerminalSize } from './presentation.js';
import type { SearchEntry } from '../core/dashboard.js';
import { recentProjects, rememberProject } from '../core/dashboard.js';

const items: MenuItem[] = [
  { label: '◆ API · generate types & client from OpenAPI', value: 'gen' },
  { label: '◆ API · probe a live API from a routes file', value: 'probe' },
  { label: '✦ Format · clean any TS / JS / PHP / CSS / JSON / MD', value: 'fmt' },
  { label: '❖ Classes · render an object model as SVG / PNG', value: 'classes' },
  { label: '⌘ Map · project tree with file roles', value: 'map' },
  { label: '⚡ MCP · give your AI the project structure', value: 'mcp' },
  { label: 'Pack · repository context for AI', value: 'pack' },
  { label: 'Dependencies · inspect file imports', value: 'deps' },
  { label: 'Routes · browse request handlers', value: 'routes' },
  { label: 'API · compare OpenAPI specifications', value: 'api-diff' },
  { label: 'API · run a local mock server', value: 'api-mock' },
  { label: 'Database · render the schema', value: 'db' },
  { label: 'Preview · show a diagram inline', value: 'preview' },
  { label: 'Doctor · check project health', value: 'doctor' },
  { label: 'MCP · install client configuration', value: 'mcp-install' },
  { label: '✕ Exit', value: 'exit' }
];

const genFields: Field[] = [
  { key: 'spec', label: 'OpenAPI file or URL', initial: 'openapi.json' },
  { key: 'out', label: 'Output file', initial: '' },
  { key: 'typesOnly', label: 'Output', options: ['types + client', 'types only'] },
  { key: 'extras', label: 'Extras', options: ['none', 'Zod', 'Query', 'Zod + Query'] },
  { key: 'split', label: 'File layout', options: ['single', 'split'] },
  { key: 'watch', label: 'Generation mode', options: ['once', 'watch'] }
];

const probeFields: Field[] = [
  { key: 'base', label: 'Base API URL', initial: 'https://api.example.com' },
  { key: 'routes', label: 'Routes file (json / txt / sitemap.xml)', initial: 'routes.json' },
  { key: 'out', label: 'Output file', initial: '' }
];

const fmtFields: Field[] = [
  { key: 'path', label: 'Path to format', initial: "." },
  { key: 'mode', label: 'Mode', options: ['write', 'check only'] }
];

const classFields: Field[] = [
  { key: 'dir', label: 'Project directory', initial: "." },
  { key: 'format', label: 'Format', options: ['png', 'svg', 'mermaid', 'json'] },
  { key: 'filter', label: 'Filter by name or path (optional)', initial: '' },
  { key: 'out', label: 'Output file (optional)', initial: '' }
];

export const App = ({ config: initialConfig }: { config: BatiConfig }) => {
  const [config, setConfig] = useState(initialConfig);
  const [root, setRoot] = useState(process.cwd());
  const [projects, setProjects] = useState<string[]>([]);
  const [toast, setToast] = useState('');
  const [selected, setSelected] = useState<SearchEntry>();
  const { rows, columns } = useTerminalSize();
  const dashboard = useDashboard(root);
  const home = () => setScreen('home');
  const notify = (message: string) => setToast(message);
  const switchProject = async (dir: string) => {
    const next = path.resolve(root, dir);
    const config = await loadConfig(next);
    setProjects(await rememberProject(next));
    setConfig(config);
    setRoot(next);
    notify('Opened ' + next);
    home();
  };
  useEffect(() => {
    let active = true;
    rememberProject(root).then((value) => { if (active) setProjects(value); })
      .catch(() => recentProjects().then((value) => { if (active) setProjects(value); }).catch(() => {}));
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(''), 3500);
    return () => clearTimeout(timer);
  }, [toast]);
  const theme = config.theme;
  const [screen, setScreen] = useState<string>('home');
  const plugins = pluginCommands(config);
  const { exit } = useApp();
  const back = home;
  const local = (value: string) => /^https?:\/\//i.test(value) ? value : path.resolve(root, value);
  const menu = [...items.slice(0, -1), { label: 'Configuration', value: 'config' }, { label: 'Project search', value: 'search' },
    { label: 'Recent projects', value: 'recent' }, ...plugins.map((plugin) => ({ label: plugin.description, value: plugin.name })), items.at(-1)!];
  const select = (screen: string) => screen === 'exit' ? exit() : setScreen(screen);
  const resultNotice = (message: string) => notify(message);

  useInput((input, key) => {
    if (screen !== 'home') return;
    if (key.escape || input === 'q') exit();
    else if (input === '/') setScreen('palette');
    else if (input === 's') setScreen('search');
    else if (input === 'r') dashboard.refresh();
    else if (input === 'p') setScreen('recent');
  });

  const body = (() => {
    switch (screen) {
      case 'palette':
      case 'search':
        return <Palette key={screen} data={dashboard.data} items={menu} global={screen === 'search'} onSelect={select} onBack={back}
          onOpen={(entry) => { setSelected(entry); setScreen('detail'); }} />;
      case 'detail':
        return <Box borderStyle="round" borderColor={theme.primary} flexDirection="column" paddingX={1}>
          <Text bold color={theme.accent}>{selected?.label}</Text>
          <Text color={theme.text}>{selected?.file}</Text>
          {selected?.detail && <Text color={theme.dim}>{selected.detail}</Text>}
          <Text color={theme.dim}>enter / esc back</Text><Dismiss onBack={() => setScreen('palette')} />
        </Box>;
      case 'recent':
        return <Box borderStyle="round" borderColor={theme.primary} flexDirection="column" paddingX={1}>
          <Text color={theme.accent} bold>Recent projects</Text>
          <SelectInput items={[...projects.map((project) => ({ label: project, value: project })), { label: 'Open another directory', value: '' }]}
            limit={Math.max(2, rows - 12)} onSelect={({ value }) => {
              if (value) void switchProject(value).catch((error) => notify(String(error)));
              else setScreen('open');
            }} />
          <Text color={theme.dim}>↑↓ navigate · enter open · esc back</Text><Escape onBack={back} />
        </Box>;
      case 'open':
        return <Wizard title="Open a project" fields={[{ key: 'dir', label: 'Project directory', initial: root }]} onBack={back}
          run={async ({ dir }) => { await switchProject(dir); return { title: 'Project opened', lines: [dir] }; }} />;

      case 'gen':
        return (
          <Wizard
            title="Generate from OpenAPI"
            fields={genFields}
            onBack={back}
            run={async (v, signal, update) => {
              const spec = local(v.spec);
              const run = () => apiGen({ root, spec, out: v.out ? local(v.out) : undefined, typesOnly: v.typesOnly === 'types only',
                zod: v.extras.includes('Zod'), query: v.extras.includes('Query'), split: v.split === 'split' });
              if (v.watch === 'watch' && /^https?:\/\//i.test(spec)) throw new Error('Watch mode requires a local specification');
              const result = await run();
              if (v.watch === 'watch') (await import('../core/api.js')).watchSpec(spec, run, update, signal);
              return result;
            }}
          />
        );
      case 'probe':
        return <Wizard title="Probe live API" fields={probeFields} onBack={back} run={(v) => apiProbe({ root, base: v.base, routes: local(v.routes), out: v.out ? local(v.out) : undefined })} />;
      case 'fmt':
        return <Wizard title="Format code" fields={fmtFields.map((field) => field.key === 'path' ? { ...field, initial: root } : field)} onBack={back} run={(v) => fmt({ paths: [v.path], check: v.mode === 'check only' })} />;
      case 'classes':
        return (
          <Wizard
            title="Render class diagram"
            fields={classFields.map((field) => field.key === 'dir' ? { ...field, initial: root } : field)}
            onBack={back}
            run={(v) => classes({ dir: v.dir, format: v.format, filter: v.filter || undefined, out: v.out ? local(v.out) : undefined })}
          />
        );
      case 'map':
        return <MapView dir={root} onBack={back} />;
      case 'mcp':
        return <Wizard title="MCP server configuration" fields={[
          { key: 'dir', label: 'Project directory', initial: root },
          { key: 'watch', label: 'Watch sources for changes', options: ['yes', 'no'] }
        ]} onBack={back} run={async (values) => {
          const { mcpConfig } = await import('../core/mcp-install.js');
          return { title: 'MCP server configuration', lines: JSON.stringify(mcpConfig(values.dir, values.watch === 'yes'), null, 2).split('\n') };
        }} />;
      case 'mcp-install':
        return <Wizard title="Install MCP configuration" fields={[
          { key: 'dir', label: 'Project directory', initial: root },
          { key: 'client', label: 'Client', options: ['all', 'claude-desktop', 'claude-code', 'cursor'] },
          { key: 'watch', label: 'Watch sources for changes', options: ['yes', 'no'] },
          { key: 'mode', label: 'Install mode', options: ['show destinations', 'install', 'replace existing bati settings'] }
        ]} onBack={back} run={async (values) => (await import('../core/mcp-install.js')).installMcp({
          dir: values.dir, client: values.client === 'all' ? undefined : values.client, watch: values.watch === 'yes',
          dryRun: values.mode === 'show destinations', replace: values.mode === 'replace existing bati settings'
        })} />;
      case 'pack':
        return <Wizard title="Pack repository context" fields={[
          { key: 'dir', label: 'Project directory', initial: root },
          { key: 'budget', label: 'Token budget', initial: '48000' },
          { key: 'format', label: 'Format', options: ['xml', 'markdown'] },
          { key: 'out', label: 'Output file (optional)' },
          { key: 'guides', label: 'Write CLAUDE.md and AGENTS.md', options: ['no', 'yes'] }
        ]} onBack={back} run={async (values) => (await import('../core/pack.js')).pack({
          ...values, dir: values.dir, out: values.out ? local(values.out) : undefined, budget: Number(values.budget), guides: values.guides === 'yes'
        })} />;
      case 'deps':
        return <Wizard title="File dependencies" fields={[
          { key: 'dir', label: 'Project directory', initial: root },
          { key: 'format', label: 'Export format', options: ['table', 'svg', 'png', 'html', 'json'] },
          { key: 'out', label: 'Output file (optional)' }
        ]} onBack={back} run={async (values) => (await import('../core/deps.js')).deps({
          dir: values.dir, format: values.format === 'table' ? undefined : values.format, out: values.out ? local(values.out) : undefined
        })} />;
      case 'routes':
        return <Wizard title="Project routes" fields={[
          { key: 'dir', label: 'Project directory', initial: root },
          { key: 'openapi', label: 'OpenAPI export', options: ['no', 'yes'] },
          { key: 'out', label: 'Output file (optional)' }
        ]} onBack={back} run={async (values) => (await import('../core/routes.js')).routes({
          dir: values.dir, openapi: values.openapi === 'yes', out: values.out ? local(values.out) : undefined
        })} />;
      case 'api-diff':
        return <Wizard title="OpenAPI diff" fields={[
          { key: 'old', label: 'Previous spec', initial: 'openapi.old.json' },
          { key: 'next', label: 'Current spec', initial: 'openapi.json' },
          { key: 'out', label: 'Report file (optional)' }
        ]} onBack={back} run={async (values) => (await import('../core/api.js')).apiDiff({ old: local(values.old), next: local(values.next), out: values.out ? local(values.out) : undefined })} />;
      case 'api-mock':
        return <Wizard title="API mock server" fields={[
          { key: 'spec', label: 'OpenAPI file or URL', initial: 'openapi.json' },
          { key: 'port', label: 'Local port', initial: '4010' }
        ]} onBack={back} run={async (values, signal) => (await (await import('../core/api.js')).startMock({ spec: local(values.spec), port: Number(values.port), signal })).result} />;
      case 'db':
        return <Wizard title="Database schema" fields={[
          { key: 'dir', label: 'Project directory', initial: root },
          { key: 'format', label: 'Output format', options: ['svg', 'png', 'mermaid', 'json', 'types', 'eloquent'] },
          { key: 'out', label: 'Output file (optional)' }
        ]} onBack={back} run={async (values) => (await import('../core/db.js')).db({ dir: values.dir, format: values.format, out: values.out ? local(values.out) : undefined })} />;
      case 'preview':
        return <Wizard title="Diagram preview" fields={[
          { key: 'file', label: 'PNG or SVG file', initial: 'bati-db.svg' }
        ]} onBack={back} run={async ({ file }) => (await (await import('../core/preview.js')).previewImage(local(file), undefined)).result} />;
      case 'doctor':
        return <Wizard title="Project health" fields={[
          { key: 'dir', label: 'Project directory', initial: root },
          { key: 'network', label: 'Registry reports', options: ['online', 'offline'] },
          { key: 'schema', label: 'Generate typed environment schema', options: ['no', 'yes'] },
          { key: 'out', label: 'Schema output file (optional)' }
        ]} onBack={back} run={async (values) => (await import('../core/doctor.js')).doctor({
          dir: values.dir, offline: values.network === 'offline', envSchema: values.schema === 'yes', out: values.out ? local(values.out) : undefined
        })} />;
      case 'config':
        return <Wizard title="Project configuration" fields={[{ key: 'dir', label: 'Project directory', initial: root }]} onBack={back}
          run={async ({ dir }) => {
            const { loadConfig } = await import('../core/config.js');
            const value = await loadConfig(dir);
            return { title: 'Project configuration', lines: JSON.stringify(value, null, 2).split('\n') };
          }} />;
      default: {
        const plugin = plugins.find((entry) => entry.name === screen);
        if (plugin) return <Wizard title={plugin.description} fields={[{ key: 'args', label: 'Arguments' }]} onBack={back}
          run={({ args }) => plugin.run({ root }, args.trim().split(/\s+/).filter(Boolean))} />;
        return <Box flexDirection="column">
          <DashboardStats data={dashboard.data} error={dashboard.error} />
          <Box flexDirection="column" borderStyle="round" borderColor={theme.primary} paddingX={1}>
            <SelectInput items={menu} limit={Math.max(2, rows - (rows >= 35 ? 19 : rows >= 24 ? 15 : 10))} onSelect={(item) => select(item.value)}
              indicatorComponent={({ isSelected }) => <Text color={theme.pink}>{isSelected ? '❯ ' : '  '}</Text>}
              itemComponent={({ label, isSelected }) => <Text wrap="truncate-end" color={isSelected ? theme.accent : theme.text} bold={isSelected}>{label}</Text>} />
          </Box>
        </Box>;
      }
    }
  })();

  return <ThemeContext.Provider value={theme}>
    <Box flexDirection="column" paddingX={columns < 45 ? 0 : 1}>
      <Banner colors={theme.gradient} compact={rows < 34 || columns < 60 || screen !== 'home'} />
      <Box flexDirection="column" key={screen}>{React.isValidElement(body) && body.type === Wizard ? React.cloneElement(body as React.ReactElement<React.ComponentProps<typeof Wizard>>, { onResult: resultNotice }) : body}</Box>
      <Text color={theme.dim} wrap="truncate-end">{root}</Text>
      {screen === 'home' ? <Text color={theme.dim} wrap="truncate-end">/ palette · s search · p projects · r refresh · q quit</Text> : null}
      {toast && !['gen', 'api-mock', 'preview', 'classes', 'db', 'deps'].includes(screen) && <Text color={theme.amber} wrap="truncate-end">{toast}</Text>}
    </Box>
  </ThemeContext.Provider>;
};

const Dismiss = ({ onBack }: { onBack: () => void }) => {
  useInput((_, key) => { if (key.escape || key.return) onBack(); });
  return null;
};

const Escape = ({ onBack }: { onBack: () => void }) => {
  useInput((_, key) => { if (key.escape) onBack(); });
  return null;
};
