import React, { useEffect, useRef, useState } from 'react';
import { Box, Text, useInput, useStdout } from 'ink';
import TextInput from 'ink-text-input';
import SelectInput from 'ink-select-input';
import Spinner from 'ink-spinner';
import { useTheme } from './presentation.js';
import { clearKitty, imageProtocol, previewImage } from '../core/preview.js';
import type { Route } from '../core/routes.js';
import type { DependencyGraph } from '../core/deps.js';
import type { TaskResult } from '../core/types.js';

export interface Field {
  key: string;
  label: string;
  initial?: string;
  options?: string[];
}

interface Props {
  title: string;
  fields: Field[];
  run: (values: Record<string, string>, signal: AbortSignal, update: (result: TaskResult) => void) => Promise<TaskResult>;
  onBack: () => void;
  onResult?: (message: string) => void;
}

export const Wizard = ({ title, fields, run, onBack, onResult }: Props) => {
  const theme = useTheme();
  const controllers = useRef<AbortController[]>([]);
  const { stdout } = useStdout();
  const [preview, setPreview] = useState(false);
  const [size, setSize] = useState({ rows: stdout.rows ?? 30, columns: stdout.columns ?? 80 });
  useEffect(() => {
    const resize = () => setSize({ rows: stdout.rows ?? 30, columns: stdout.columns ?? 80 });
    stdout.on('resize', resize);
    return () => { stdout.off('resize', resize); };
  }, [stdout]);
  const [offset, setOffset] = useState(0);
  const [sort, setSort] = useState(0);
  const height = Math.max(2, size.rows - 17);
  const [index, setIndex] = useState(0);
  const [values, setValues] = useState<Record<string, string>>({});
  const [draft, setDraft] = useState(fields[0]?.initial ?? '');
  const [phase, setPhase] = useState<'input' | 'running' | 'done' | 'error'>('input');
  const [result, setResult] = useState<TaskResult>();
  const [error, setError] = useState('');

  const commit = (v: string) => {
    const next = { ...values, [fields[index].key]: v };
    setValues(next);
    if (index + 1 < fields.length) {
      setIndex(index + 1);
      setDraft(fields[index + 1].initial ?? '');
    } else setPhase('running');
  };

  useEffect(() => {
    if (phase !== 'running') return;
    const controller = new AbortController();
    controllers.current.push(controller);
    run(values, controller.signal, setResult)
      .then((r) => {
        if (controller.signal.aborted) return;
        setResult(r);
        onResult?.(r.title);
        setPhase('done');
      })
      .catch((e) => {
        if (controller.signal.aborted) return;
        setError(String(e?.message ?? e));
        setPhase('error');
      });
  }, [phase]);

  useEffect(() => () => controllers.current.forEach((controller) => controller.abort()), []);

  const protocol = imageProtocol(process.env, !!stdout.isTTY);
  const canPreview = !!(protocol && result?.output && /\.(png|svg)$/i.test(result.output));
  const previewRows = Math.max(3, size.rows - 15);
  useEffect(() => {
    if (!preview || !canPreview) return;
    let active = true;
    const timer = setTimeout(() => {
      previewImage(result!.output!, protocol, size.columns - 3, previewRows - 1).then(({ sequence }) => {
        if (active && sequence) stdout.write(`\x1b7\x1b[${previewRows + 5}A\x1b[4G${sequence}\x1b8`);
      }).catch((failure) => {
        if (active) { setPreview(false); setError(String(failure)); }
      });
    }, 140);
    return () => {
      active = false;
      clearTimeout(timer);
      if (protocol === 'kitty') stdout.write(clearKitty);
    };
  }, [preview, canPreview, result?.output, size, stdout]);
  const routeRows = result?.title === 'Project routes' ? result.data as Route[] : undefined;
  const graph = result?.title === 'File dependencies' ? result.data as DependencyGraph : undefined;
  const sortNames = ['path', 'incoming', 'outgoing'];
  const rows = graph ? [...graph.files].sort((a, b) => (sort === 1 ? b.importedBy - a.importedBy : sort === 2 ? b.imports - a.imports : 0) || a.path.localeCompare(b.path)) : [];
  useInput((input, key) => {
    if (preview && (key.escape || key.return || input === 'p')) { setPreview(false); return; }
    if (phase === 'done') {
      if (canPreview && input === 'p') setPreview(true);
      if (key.downArrow) setOffset((value) => Math.min(Math.max(0, (graph ? rows.length : result?.lines.length ?? 0) - height), value + 1));
      if (key.upArrow) setOffset((value) => Math.max(0, value - 1));
      if (graph && input === 's') { setSort((value) => (value + 1) % sortNames.length); setOffset(0); }
    }
    if (key.escape) onBack();
    if ((phase === 'done' || phase === 'error') && key.return) onBack();
  });

  return (
    <Box flexDirection="column" borderStyle="round" borderColor={theme.primary} paddingX={2} paddingY={1}>
      <Text bold color={theme.accent}>
        {title}
      </Text>
      {phase === 'input' && <Text color={theme.pink}>{'━'.repeat(Math.ceil(12 * (index + 1) / fields.length))}<Text color={theme.dim}>{'─'.repeat(12 - Math.ceil(12 * (index + 1) / fields.length))} {index + 1}/{fields.length}</Text></Text>}
      <Box flexDirection="column" marginTop={1}>
        {phase === 'input' && fields.slice(Math.max(0, index - 2), index).map((f) => (
          <Text key={f.key}>
            <Text color={theme.green}>✔ </Text>
            <Text color={theme.dim}>{f.label}: </Text>
            <Text color={theme.text}>{values[f.key] || '—'}</Text>
          </Text>
        ))}
        {phase === 'input' && (
          <Box flexDirection="column">
            <Text>
              <Text color={theme.pink}>❯ </Text>
              <Text color={theme.text}>{fields[index].label}</Text>
            </Text>
            {fields[index].options ? (
              <SelectInput
                items={fields[index].options!.map((o) => ({ label: o, value: o }))}
                onSelect={(i) => commit(i.value)}
                indicatorComponent={({ isSelected }) => <Text color={theme.primary}>{isSelected ? '❯ ' : '  '}</Text>}
                itemComponent={({ label, isSelected }) => (
                  <Text color={isSelected ? theme.accent : theme.text} bold={isSelected}>
                    {label}
                  </Text>
                )}
              />
            ) : (
              <Box>
                <Text color={theme.primary}>  </Text>
                <TextInput value={draft} onChange={setDraft} onSubmit={() => commit(draft)} />
              </Box>
            )}
          </Box>
        )}
        {phase === 'running' && (
          <Text color={theme.accent}>
            <Spinner type="dots12" /> working…
          </Text>
        )}
        {phase === 'done' && result && (
          <Box flexDirection="column" marginTop={1}>
            <Text bold color={result.exitCode ? theme.red : theme.green}>
              {result.exitCode ? '✗' : '✔'} {result.title}
            </Text>
            {preview && <Box height={previewRows} />}
            {error && <Text color={theme.red} wrap="truncate-end">{error}</Text>}
            {graph && !preview && <Text color={theme.accent}> IN OUT  FILE · sorted by {sortNames[sort]}</Text>}
            {!preview && (graph ? rows.map((row) => `${String(row.importedBy).padStart(3)} ${String(row.imports).padStart(3)}  ${row.path}`) : result.lines).slice(offset, offset + height).map((l, i) => (
              <Text key={i} color={theme.text} wrap="truncate-end">
                {'  '}
                {routeRows && /^  [A-Z]+ /.test(l) ? <><Text color={l.trimStart().startsWith('GET ') ? theme.accent : theme.pink} bold>{l.slice(0, 9)}</Text>{l.slice(9)}</> : l}
              </Text>
            ))}
          </Box>
        )}
        {phase === 'error' && (
          <Box marginTop={1} flexDirection="column">
            <Text bold color={theme.red}>
              ✗ failed
            </Text>
            <Text color={theme.text}>{error}</Text>
          </Box>
        )}
      </Box>
      <Box marginTop={1}>
        <Text color={theme.dim}>{phase === 'input' ? 'enter confirm · esc back' : phase === 'running' ? 'esc back' : preview ? 'p / esc close preview' : `↑↓ scroll · ${graph ? 's sort · ' : ''}${canPreview ? 'p preview · ' : ''}enter / esc back`}</Text>
      </Box>
    </Box>
  );
};
