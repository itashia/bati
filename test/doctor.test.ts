import { expect, test } from 'vitest';
import { doctor, parseEnv, scanSecrets, typedEnv } from '../src/core/doctor.js';

test('redacts detected credentials and emits typed validators without values', () => {
  const fake = 'ghp_' + '1234567890'.repeat(4);
  const finding = scanSecrets(`TOKEN=${fake}`, '.env');
  expect(finding[0]).toMatchObject({ rule: 'GitHub token', line: 1 });
  expect(JSON.stringify(finding)).not.toContain(fake);
  expect(typedEnv(parseEnv('PORT=8000\nAPP_DEBUG="false"\nPASSWORD="someprivateinput"'))).toMatch(/transform\(Number\)/);
  expect(typedEnv(parseEnv('PASSWORD="someprivateinput"'))).not.toContain('someprivateinput');
});

test('reports local diagnostics and skips registry calls offline', async () => {
  const result = await doctor({ dir: 'test/fixtures/express', offline: true });
  expect(result.data).toMatchObject({
    env: { hasExample: true, hasEnv: false },
    dependencies: [{ manager: 'npm', status: 'skipped' }, { manager: 'npm', status: 'skipped' }],
    findings: expect.arrayContaining([expect.objectContaining({ rule: 'dependency-cycle' })])
  });
});
