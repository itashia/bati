import { appendFileSync, readFileSync } from 'node:fs';
import path from 'node:path';

const reports = process.argv[2];
const root = path.resolve(process.env.GITHUB_WORKSPACE ?? process.cwd());
const folder = path.resolve(process.env.BATI_ACTION_PROJECT ?? root);
const prefix = path.relative(root, folder);
const oldSpec = process.env.BATI_ACTION_OLD_SPEC;
const newSpec = process.env.BATI_ACTION_NEW_SPEC;
const escape = (text) => String(text ?? '').replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
const property = (text) => escape(text).replaceAll(':', '%3A').replaceAll(',', '%2C');

function annotate(level, title, message, file, line) {
  const relative = file ? path.join(prefix, file).split(path.sep).join('/') : undefined;
  const fields = [`title=${property(title)}`, relative && `file=${property(relative)}`, Number.isInteger(line) && line > 0 && `line=${line}`].filter(Boolean);
  console.log(`::${level} ${fields.join(',')}::${escape(message)}`);
}

const specs = oldSpec && newSpec;
const checks = [
  { title: 'Repository health', name: 'doctor' },
  { title: 'Dependency cycles', name: 'deps' },
  ...(specs ? [{ title: 'OpenAPI compatibility', name: 'diff' }] : [])
];

if (Boolean(oldSpec) !== Boolean(newSpec)) {
  annotate('error', 'OpenAPI compatibility', 'Supply both old-spec and new-spec.');
  process.exitCode = 2;
}

const summary = ['## bati checks', '', '| Check | Result |', '| --- | --- |'];
for (const { title, name } of checks) {
  let report;
  let status;
  try {
    status = Number(readFileSync(path.join(reports, name + '.status'), 'utf8').trim());
    report = JSON.parse(readFileSync(path.join(reports, name + '.json'), 'utf8'));
  } catch {
    annotate('error', title, `bati did not return a JSON report${status ? ` (exit ${status})` : ''}.`);
    process.exitCode = 2;
    summary.push(`| ${title} | Failed to run |`);
    continue;
  }
  if (report.error) annotate('error', title, report.error);
  const data = report.data;
  if (name === 'doctor') {
    for (const finding of data?.findings ?? []) annotate(finding.severity, finding.rule, finding.message, finding.file, finding.line);
    for (const report of data?.dependencies ?? []) {
      if (report.status === 'unavailable') annotate('warning', title, `${report.manager} ${report.operation} is unavailable`);
    }
  } else if (name === 'deps') {
    for (const cycle of data?.cycles ?? []) {
      const line = data.edges.find((edge) => edge.from === cycle[0] && cycle.includes(edge.to))?.lines[0];
      annotate('error', title, `Circular imports among ${cycle.join(', ')}`, cycle[0], line);
    }
  } else {
    const file = /^https?:\/\//i.test(newSpec) ? undefined : path.relative(folder, path.resolve(folder, newSpec));
    for (const change of data?.changes ?? []) annotate(change.breaking ? 'error' : 'notice', title, `${change.operation} · ${change.message}`, file);
  }
  if (status !== 0) process.exitCode = Math.max(process.exitCode ?? 0, status);
  const detail = name === 'doctor' && data ? ` · ${data.score}/100` : '';
  summary.push(`| ${title} | ${status === 0 ? 'Passed' : 'Failed'}${detail} |`);
}
if (!specs) summary.push('| OpenAPI compatibility | Skipped |');
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary.join('\n') + '\n');
