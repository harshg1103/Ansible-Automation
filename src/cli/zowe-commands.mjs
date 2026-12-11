import fs from 'node:fs';
import path from 'node:path';
import { ZoweClient } from '../ansible/zowe-client.mjs';
import { c, renderMainframeSnapshot } from './display.mjs';

/**
 * Executes a simulated `zowe` CLI command against the running MockZoweServer.
 * @param {string[]} args
 * @param {{ baseUrl: string, baseDir: string, store: import('../server/mainframe-store.mjs').MainframeStore }} ctx
 */
export async function runZoweCommand(args, ctx) {
  const [group, action, ...rest] = args;
  if (!group || group === 'help' || group === '--help') {
    return { exitCode: 0, output: getZoweHelpText() };
  }

  const client = new ZoweClient(ctx.baseUrl);
  const needsZosmfAuth = ['files', 'zos-files', 'jobs', 'zos-jobs'].includes(group);
  if (needsZosmfAuth) {
    await client.login('ZOSUSER');
  }

  if (group === 'state') {
    return { exitCode: 0, output: renderMainframeSnapshot(ctx.store) };
  }

  if (group === 'reset') {
    ctx.store.reset();
    return { exitCode: 0, output: `${c.green}Simulated mainframe DASD & JES2 state cleared.${c.reset}` };
  }

  if (group === 'gateway' && action === 'status') {
    const status = await client.getGatewayStatus();
    return { exitCode: 0, output: JSON.stringify(status, null, 2) };
  }

  if (group === 'auth' && action === 'login') {
    const user = rest[0] === 'apiml' ? (rest[1] ?? 'ZOSUSER') : (rest[0] ?? 'ZOSUSER');
    const res = await client.login(user);
    return {
      exitCode: 0,
      output: `${c.green}Login successful!${c.reset} Token stored for ${res.username} (${res.tokenType}): ${res.token.slice(0, 24)}...`
    };
  }

  if (group === 'files' || group === 'zos-files') {
    return handleFilesCommand(action, rest, client, ctx.baseDir);
  }

  if (group === 'jobs' || group === 'zos-jobs') {
    return handleJobsCommand(action, rest, client);
  }

  return {
    exitCode: 1,
    output: `${c.red}Unknown zowe command: ${args.join(' ')}${c.reset}\n\n${getZoweHelpText()}`
  };
}

async function handleFilesCommand(action, rest, client, baseDir) {
  const [sub, target, extra] = rest;

  if (action === 'list' && (sub === 'ds' || sub === 'data-set')) {
    const pattern = target ?? '*';
    const res = await client.listDatasets(pattern);
    if (res.items.length === 0) {
      return { exitCode: 0, output: `No datasets found matching "${pattern}".` };
    }
    const lines = res.items.map(
      (ds) => `${ds.dsname.padEnd(28)} ${ds.dsorg.padEnd(4)} ${ds.recfm.padEnd(4)} LRECL=${ds.lrecl}  MEMBERS=${ds.memberCount}`
    );
    return { exitCode: 0, output: lines.join('\n') };
  }

  if (action === 'list' && (sub === 'am' || sub === 'all-members')) {
    if (!target) throw new Error('Specify a dataset name: zowe files list am <DSNAME>');
    const res = await client.listMembers(target);
    return {
      exitCode: 0,
      output: res.items.map((m) => `${m.member.padEnd(10)} (${m.sizeLines} lines)`).join('\n') || '(no members)'
    };
  }

  if (action === 'view' && (sub === 'ds' || sub === 'data-set')) {
    if (!target) throw new Error('Specify a dataset/member: zowe files view ds "ZOSMF.DEMO.COBOL(PAYROLL)"');
    const content = await client.readDatasetContent(target);
    return { exitCode: 0, output: content };
  }

  if (action === 'create' && (sub === 'pds' || sub === 'data-set-pds')) {
    if (!target) throw new Error('Specify dataset name: zowe files create pds <DSNAME>');
    const created = await client.createDataset(target, { type: 'PDS' });
    return { exitCode: 0, output: `${c.green}Data set created:${c.reset} ${created.dsname} (${created.dstype})` };
  }

  if (action === 'upload' && (sub === 'ftds' || sub === 'file-to-data-set')) {
    if (!target || !extra) throw new Error('Usage: zowe files upload ftds <localFile> <DSNAME(MEMBER)>');
    const localPath = path.isAbsolute(target) ? target : path.resolve(baseDir, target);
    const content = fs.readFileSync(localPath, 'utf8');
    const res = await client.uploadDatasetContent(extra, content);
    return { exitCode: 0, output: `${c.green}Uploaded${c.reset} ${res.bytes} bytes to ${res.dsname}(${res.member ?? ''})` };
  }

  throw new Error(`Unsupported files subcommand: ${action ?? ''} ${sub ?? ''}`);
}

async function handleJobsCommand(action, rest, client) {
  const [sub, arg1, arg2, arg3] = rest;

  if (action === 'list' && (!sub || sub === 'jobs')) {
    const jobs = await client.listJobs();
    if (jobs.length === 0) {
      return { exitCode: 0, output: 'No jobs in JES2 spool.' };
    }
    return {
      exitCode: 0,
      output: jobs.map((j) => `${j.jobid}  ${j.jobname.padEnd(8)}  ${j.status.padEnd(8)}  ${j.retcode}`).join('\n')
    };
  }

  if (action === 'submit' && (sub === 'ds' || sub === 'data-set')) {
    if (!arg1) throw new Error('Usage: zowe jobs submit ds <DSNAME(MEMBER)>');
    const job = await client.submitJobFromDataset(arg1);
    return {
      exitCode: 0,
      output: `jobid:   ${job.jobid}\njobname: ${job.jobname}\nstatus:  ${job.status}\nretcode: ${job.retcode}`
    };
  }

  if (action === 'view' && (sub === 'sf' || sub === 'all-spool-content' || sub === 'sfbi')) {
    if (!arg1) throw new Error('Usage: zowe jobs view sf <JOBID> [SPOOL_ID]');
    const jobs = await client.listJobs();
    const job = jobs.find((j) => j.jobid === arg1.toUpperCase());
    if (!job) throw new Error(`Job ${arg1} not found`);

    const spoolFiles = await client.getJobSpoolFiles(job.jobname, job.jobid);
    if ((sub === 'sfbi' || sub === 'sf') && arg2) {
      const records = await client.getJobSpoolRecords(job.jobname, job.jobid, arg2);
      return { exitCode: 0, output: records };
    }
    if (sub === 'sf' && !arg2) {
      return {
        exitCode: 0,
        output: spoolFiles.map((s) => `${String(s.id).padStart(4)}  ${s.ddname.padEnd(10)}  lines=${s['record-count']}`).join('\n')
      };
    }
    const parts = [];
    for (const sf of spoolFiles) {
      const records = await client.getJobSpoolRecords(job.jobname, job.jobid, sf.id);
      parts.push(`--- ${sf.ddname} (ID ${sf.id}) ---\n${records}`);
    }
    return { exitCode: 0, output: parts.join('\n\n') };
  }

  throw new Error(`Unsupported jobs subcommand: ${action ?? ''} ${sub ?? ''}`);
}

export function getZoweHelpText() {
  return [
    `${c.bold}Simulated Zowe CLI Commands:${c.reset}`,
    '  zowe gateway status                  Check Zowe API ML gateway health',
    '  zowe auth login [apiml] [user]       Obtain simulated API ML JWT token',
    '  zowe files list ds [pattern]         List simulated DASD datasets',
    '  zowe files list am <DSNAME>          List members in a PDS',
    '  zowe files view ds <DSNAME(MEMBER)>  View dataset member contents',
    '  zowe files create pds <DSNAME>       Allocate a PDS dataset',
    '  zowe files upload ftds <src> <dest>  Upload local file to PDS member',
    '  zowe jobs list jobs                  List JES2 jobs',
    '  zowe jobs submit ds <DSNAME(MEMBER)> Submit JCL from dataset',
    '  zowe jobs view sf <JOBID>            List spool DDs for a job',
    '  zowe jobs view sfbi <JOBID> <ID>     View specific spool DD records',
    '  zowe state                           Show full simulated DASD & JES2 state',
    '  zowe reset                           Clear simulated mainframe state'
  ].join('\n');
}
