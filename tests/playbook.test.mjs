import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MainframeStore } from '../src/server/mainframe-store.mjs';
import { MockZoweServer } from '../src/server/mock-zowe-server.mjs';
import { PlaybookRunner } from '../src/ansible/playbook-runner.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

test('PlaybookRunner executes provision & deploy playbook and demonstrates idempotency on re-run', async () => {
  const store = new MainframeStore();
  const server = new MockZoweServer(store, { port: 0 });
  const { url } = await server.start();

  try {
    const runner = new PlaybookRunner({ baseDir: rootDir, defaultEndpoint: url });

    // First run: provisions 3 datasets, uploads 2 members, submits 1 job => changed=6, ok=3
    const first = await runner.runFile('playbooks/01_provision_and_deploy.yml');
    assert.equal(first.stats.failed, 0);
    assert.equal(first.stats.changed, 6);
    assert.equal(first.stats.ok, 3);

    const debugTask = first.plays[0].tasks.at(-1);
    assert.ok(Array.isArray(debugTask.result.debugOutput));
    assert.match(debugTask.result.debugOutput.join('\n'), /TOTAL NET PAYROLL DISBURSED: \$9820\.00/);

    // Second run: datasets and members already match => only job submit is changed (changed=1, ok=8)
    const second = await runner.runFile('playbooks/01_provision_and_deploy.yml');
    assert.equal(second.stats.failed, 0);
    assert.equal(second.stats.changed, 1);
    assert.equal(second.stats.ok, 8);
  } finally {
    await server.stop();
  }
});

test('PlaybookRunner captures JCL ERROR cleanly when ignore_errors is true', async () => {
  const store = new MainframeStore();
  const server = new MockZoweServer(store, { port: 0 });
  const { url } = await server.start();

  try {
    const runner = new PlaybookRunner({ baseDir: rootDir, defaultEndpoint: url });
    const summary = await runner.runFile('playbooks/02_jcl_error_demo.yml');

    assert.equal(summary.stats.failed, 0);
    const submitTask = summary.plays[0].tasks[3];
    assert.equal(submitTask.status, 'ignored');
    assert.equal(submitTask.result.ret_code, 'JCL ERROR');

    const debugTask = summary.plays[0].tasks[4];
    assert.match(debugTask.result.debugOutput, /status=JCL ERROR/);
  } finally {
    await server.stop();
  }
});
