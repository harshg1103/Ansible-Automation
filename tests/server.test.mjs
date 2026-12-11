import test from 'node:test';
import assert from 'node:assert/strict';
import { MainframeStore } from '../src/server/mainframe-store.mjs';
import { MockZoweServer } from '../src/server/mock-zowe-server.mjs';
import { ZoweClient } from '../src/ansible/zowe-client.mjs';

test('MockZoweServer enforces API ML JWT auth and executes COBOL JCL end-to-end', async () => {
  const store = new MainframeStore();
  const server = new MockZoweServer(store, { port: 0 });
  const { url } = await server.start();

  try {
    const client = new ZoweClient(url);

    // Unauthenticated z/OSMF request must fail with 401
    await assert.rejects(() => client.listDatasets('*'), (err) => err.statusCode === 401);

    const gw = await client.getGatewayStatus();
    assert.equal(gw.status, 'UP');

    const auth = await client.login('ZOSUSER');
    assert.equal(auth.authenticated, true);
    assert.ok(auth.token.length > 10);

    await client.createDataset('ZOSMF.TEST.COBOL', { type: 'PDS', record_format: 'FB', record_length: 80 });
    await client.createDataset('ZOSMF.TEST.JCL', { type: 'PDS', record_format: 'FB', record_length: 80 });
    await client.createDataset('ZOSMF.TEST.LOAD', { type: 'PDSE', record_format: 'U', record_length: 0 });

    const cobol = [
      '       IDENTIFICATION DIVISION.',
      '       PROGRAM-ID. TESTPGM.',
      '       PROCEDURE DIVISION.',
      '           DISPLAY "HELLO FROM SIMULATED ZOS".',
      '           STOP RUN.'
    ].join('\n');
    await client.uploadDatasetContent('ZOSMF.TEST.COBOL(TESTPGM)', cobol);

    const jcl = [
      '//TESTJOB1 JOB (ACCT),"TEST",CLASS=A',
      '//STEP1    EXEC IGYWCLG',
      '//COBOL.SYSIN  DD DSN=ZOSMF.TEST.COBOL(TESTPGM),DISP=SHR',
      '//LKED.SYSLMOD DD DSN=ZOSMF.TEST.LOAD(TESTPGM),DISP=SHR'
    ].join('\n');
    await client.uploadDatasetContent('ZOSMF.TEST.JCL(RUNME)', jcl);

    const job = await client.submitJobFromDataset('ZOSMF.TEST.JCL(RUNME)');
    assert.equal(job.jobname, 'TESTJOB1');
    assert.equal(job.retcode, 'CC 0000');

    const spools = await client.getJobSpoolFiles(job.jobname, job.jobid);
    const sysout = spools.find((s) => s.ddname === 'SYSOUT');
    assert.ok(sysout);

    const records = await client.getJobSpoolRecords(job.jobname, job.jobid, sysout.id);
    assert.match(records, /HELLO FROM SIMULATED ZOS/);
  } finally {
    await server.stop();
  }
});

test('MockZoweServer returns JCL ERROR when referenced dataset is missing', async () => {
  const store = new MainframeStore();
  const server = new MockZoweServer(store, { port: 0 });
  const { url } = await server.start();

  try {
    const client = new ZoweClient(url);
    await client.login('ZOSUSER');
    await client.createDataset('ZOSMF.TEST.JCL', { type: 'PDS' });
    await client.uploadDatasetContent(
      'ZOSMF.TEST.JCL(BAD)',
      '//BADJOB JOB (1),"ERR"\n//STEP1 EXEC PGM=IEFBR14\n//IN DD DSN=NO.SUCH.DATASET,DISP=SHR\n'
    );

    const job = await client.submitJobFromDataset('ZOSMF.TEST.JCL(BAD)');
    assert.equal(job.retcode, 'JCL ERROR');
    assert.match(job.errorSummary, /NO\.SUCH\.DATASET NOT FOUND/);
  } finally {
    await server.stop();
  }
});
