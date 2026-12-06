import React, { useEffect, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import Spinner from 'ink-spinner';
import { roleColors } from '../theme.js';
import type { TreeRow } from '../core/scan.js';
import { useTerminalSize, useTheme } from './presentation.js';
import type { ProjectModel } from '../core/types.js';

export const MapView = ({ dir, onBack }: { dir: string; onBack: () => void }) => {
  const theme = useTheme();
  const [error, setError] = useState('');
  const [stats, setStats] = useState<Array<[string, number]>>([]);
  const [model, setModel] = useState<ProjectModel>();
  const [rows, setRows] = useState<TreeRow[]>([]);
  const [offset, setOffset] = useState(0);
  const { rows: terminalRows, columns } = useTerminalSize();
  const height = Math.max(2, terminalRows - 16);

  useEffect(() => {
    let active = true;
    import('../core/scan.js').then(async ({ scanProject, treeRows, roleStats }) => {
      const current = await scanProject(dir);
      if (active) { setModel(current); setRows(treeRows(current)); setStats(roleStats(current)); }
    }).catch((error) => { if (active) setError(String(error)); });
    return () => { active = false; };
  }, [dir]);

  useInput((_, key) => {
    if (key.escape || key.return) onBack();
    if (key.downArrow) setOffset((o) => Math.min(Math.max(0, rows.length - height), o + 1));
    if (key.upArrow) setOffset((o) => Math.max(0, o - 1));
    if (key.pageDown) setOffset((o) => Math.min(Math.max(0, rows.length - height), o + height));
    if (key.pageUp) setOffset((o) => Math.max(0, o - height));
  });

  if (error) return <Text color={theme.red}>{error} · esc back</Text>;
  if (!model)
    return (
      <Text color={theme.accent}>
        <Spinner type="dots12" /> scanning project…
      </Text>
    );

  const max = stats[0]?.[1] ?? 1;

  return (
    <Box flexDirection="column">
      <Box borderStyle="round" borderColor={theme.primary} paddingX={2} flexDirection="column">
        <Text bold color={theme.accent}>
          {model.files.length} files · {model.classes.length} types · {model.edges.length} relations
        </Text>
        {stats.slice(0, terminalRows < 24 ? 2 : 5).map(([role, n]) => (
          <Text key={role}>
            <Text color={roleColors[role] ?? theme.text}>{role.padEnd(12)}</Text>
            <Text color={roleColors[role] ?? theme.text}>{'█'.repeat(Math.max(1, Math.round((n / max) * Math.max(4, Math.min(28, columns - 30)))))}</Text>
            <Text color={theme.dim}> {n}</Text>
          </Text>
        ))}
      </Box>
      <Box borderStyle="round" borderColor={theme.dim} paddingX={2} flexDirection="column" marginTop={1}>
        {rows.slice(offset, offset + height).map((r, i) => (
          <Text key={i} wrap="truncate-end">
            <Text color={theme.dim}>{r.prefix}</Text>
            <Text color={r.dir ? theme.primary : theme.text} bold={r.dir}>
              {r.name}
            </Text>
            {r.role ? <Text color={roleColors[r.role] ?? theme.dim}> ‹{r.role}›</Text> : null}
            {r.meta ? <Text color={theme.dim}> {r.meta}</Text> : null}
          </Text>
        ))}
      </Box>
      <Text color={theme.dim}>
        ↑↓ scroll · pgup/pgdn · {Math.min(offset + height, rows.length)}/{rows.length} · enter back
      </Text>
    </Box>
  );
};
