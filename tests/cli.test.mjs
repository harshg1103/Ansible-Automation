import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCli } from '../src/cli.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function makeBufferStream() {
  let text = '';
  return {
    stream: { write(chunk) { text += String(chunk); } },
    read() { return text; }
  };
}

test('CLI runs demo --auto and persisted zowe inspection commands', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zowe-sim-test-'));
  const stateFilePath = path.join(tmpDir, 'dasd_state.json');

  try {
    const out1 = makeBufferStream();
    const err1 = makeBufferStream();
    const demoCode = await runCli(['demo', '--auto'], {
      baseDir: rootDir,
      stateFilePath,
      stdout: out1.stream,
      stderr: err1.stream
    });
    assert.equal(demoCode, 0);
    assert.match(out1.read(), /ANSIBLE AUTOMATION IN ZOWE/);
    assert.match(out1.read(), /PLAY RECAP/);
    assert.match(out1.read(), /TOTAL NET PAYROLL DISBURSED/);

    const out2 = makeBufferStream();
    const zoweFilesCode = await runCli(['zowe', 'files', 'list', 'ds', 'ZOSMF.DEMO.*'], {
      baseDir: rootDir,
      stateFilePath,
      stdout: out2.stream,
      stderr: err1.stream
    });
    assert.equal(zoweFilesCode, 0);
    assert.match(out2.read(), /ZOSMF\.DEMO\.COBOL/);
    assert.match(out2.read(), /ZOSMF\.DEMO\.JCL/);

    const outMembers = makeBufferStream();
    assert.equal(await runCli(['zowe', 'files', 'list', 'am', 'ZOSMF.DEMO.COBOL'], {
      baseDir: rootDir,
      stateFilePath,
      stdout: outMembers.stream,
      stderr: err1.stream
    }), 0);
    assert.match(outMembers.read(), /PAYROLL/);

    const outView = makeBufferStream();
    assert.equal(await runCli(['zowe', 'files', 'view', 'ds', 'ZOSMF.DEMO.COBOL(PAYROLL)'], {
      baseDir: rootDir,
      stateFilePath,
      stdout: outView.stream,
      stderr: err1.stream
    }), 0);
    assert.match(outView.read(), /PROGRAM-ID\. PAYROLL\./);

    const outJobs = makeBufferStream();
    assert.equal(await runCli(['zowe', 'jobs', 'list', 'jobs'], {
      baseDir: rootDir,
      stateFilePath,
      stdout: outJobs.stream,
      stderr: err1.stream
    }), 0);
    assert.match(outJobs.read(), /JOB00101\s+PAYROLLJ\s+OUTPUT\s+CC 0000/);

    const outSpool = makeBufferStream();
    assert.equal(await runCli(['zowe', 'jobs', 'view', 'sfbi', 'JOB00101', '104'], {
      baseDir: rootDir,
      stateFilePath,
      stdout: outSpool.stream,
      stderr: err1.stream
    }), 0);
    assert.match(outSpool.read(), /ZOWE \+ ANSIBLE BATCH PAYROLL REPORT/);

    const outState = makeBufferStream();
    assert.equal(await runCli(['zowe', 'state'], {
      baseDir: rootDir,
      stateFilePath,
      stdout: outState.stream,
      stderr: err1.stream
    }), 0);
    assert.match(outState.read(), /SIMULATED z\/OS MAINFRAME STATE/);

    const outGw = makeBufferStream();
    assert.equal(await runCli(['zowe', 'gateway', 'status'], {
      baseDir: rootDir,
      stateFilePath,
      stdout: outGw.stream,
      stderr: err1.stream
    }), 0);
    assert.match(outGw.read(), /"status": "UP"/);

    const outPlaybook = makeBufferStream();
    assert.equal(await runCli(['playbook', 'playbooks/02_jcl_error_demo.yml'], {
      baseDir: rootDir,
      stateFilePath,
      stdout: outPlaybook.stream,
      stderr: err1.stream
    }), 0);
    assert.match(outPlaybook.read(), /JCL ERROR/);

    const out3 = makeBufferStream();
    const resetCode = await runCli(['reset'], {
      baseDir: rootDir,
      stateFilePath,
      stdout: out3.stream,
      stderr: err1.stream
    });
    assert.equal(resetCode, 0);
    assert.equal(fs.existsSync(stateFilePath), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
