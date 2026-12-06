import React, { useEffect, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import Spinner from 'ink-spinner';
import TextInput from 'ink-text-input';
import SelectInput from 'ink-select-input';
import { roleColors } from '../theme.js';
import { useTerminalSize, useTheme } from './presentation.js';
import { fuzzyFind, type SearchEntry, type inspectProject } from '../core/dashboard.js';

type Snapshot = Awaited<ReturnType<typeof inspectProject>>;
export type MenuItem = { label: string; value: string };

export function useDashboard(root: string) {
  const [state, setState] = useState<{ root: string; data?: Snapshot; error?: string }>({ root });
  const [revision, refresh] = useState(0);
  useEffect(() => {
    let current = true;
    import('../core/dashboard.js').then((module) => module.inspectProject(root)).then((data) => {
      if (current) setState({ root, data });
    }).catch((error) => { if (current) setState({ root, error: String(error) }); });
    return () => { current = false; };
  }, [root, revision]);
  useEffect(() => {
    const timer = setInterval(() => refresh((value) => value + 1), 30_000);
    return () => clearInterval(timer);
  }, [root]);
  return { ...(state.root === root ? state : {}), refresh: () => refresh((value) => value + 1) };
}

export function DashboardStats({ data, error }: { data?: Snapshot; error?: string }) {
  const theme = useTheme();
  const { rows, columns } = useTerminalSize();
  if (!data) return <Box borderStyle="round" borderColor={theme.primary} paddingX={1}>
    <Text color={error ? theme.red : theme.accent}>{error ?? <><Spinner type="dots12" /> Indexing project</>}</Text>
  </Box>;
  const width = Math.max(4, Math.min(20, columns - 26));
  return <Box borderStyle="round" borderColor={theme.primary} flexDirection="column" paddingX={1}>
    <Text color={theme.accent} bold wrap="truncate-end">{data.files} files · {data.classes} classes · {data.routes} routes · {data.cycles} cycles</Text>
    {rows >= 24 && data.roles.slice(0, rows >= 35 ? 4 : 2).map(([role, count]) => <Text key={role} color={roleColors[role] ?? theme.text}>
      {role.padEnd(12)} {'━'.repeat(Math.max(1, Math.round(width * count / data.roles[0][1])))} {count}
    </Text>)}
    {rows >= 24 && <Text color={theme.amber} wrap="truncate-end">Hotspot {data.hotspots[0] ? `${data.hotspots[0].file} · ${data.hotspots[0].score}` : '· no Git churn available'}</Text>}
  </Box>;
}

export function Palette({ data, items, global, onSelect, onOpen, onBack }: {
  data?: Snapshot; items: MenuItem[]; global: boolean; onSelect: (command: string) => void; onOpen: (entry: SearchEntry) => void; onBack: () => void;
}) {
  const theme = useTheme();
  const { rows } = useTerminalSize();
  const [query, setQuery] = useState('');
  const commands = global ? [] : items.filter((item) => item.value !== 'exit').map((item) => ({ ...item, entry: undefined as SearchEntry | undefined }));
  const files = (data?.entries ?? []).filter((entry) => global || entry.kind === 'file').map((entry, index) => ({
    label: `${entry.kind} · ${entry.label}${entry.file !== entry.label ? ' · ' + entry.file : ''}`, value: `file:${index}`, entry
  }));
  const matches = fuzzyFind(query, [...commands, ...files], (item) => item.label, 150);
  useInput((_, key) => { if (key.escape) onBack(); });
  return <Box flexDirection="column" paddingX={1} borderStyle="round" borderColor={theme.primary}>
    <Text bold color={theme.accent}>{global ? 'Project search' : 'Command palette'}</Text>
    <Box><Text color={theme.pink}>❯ </Text><TextInput value={query} onChange={setQuery} placeholder={global ? 'Classes, routes, endpoints, files' : 'Commands and files'} /></Box>
    {matches.length ? <SelectInput key={query} items={matches} limit={Math.max(2, rows - 12)} onSelect={(item) => { const match = matches.find((entry) => entry.value === item.value); if (match?.entry) onOpen(match.entry); else onSelect(item.value); }} /> :
      <Text color={theme.dim}>{data ? 'No matching results' : 'Project index is loading'}</Text>}
    <Text color={theme.dim}>↑↓ navigate · enter open · esc back</Text>
  </Box>;
}
