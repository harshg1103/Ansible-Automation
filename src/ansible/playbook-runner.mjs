import fs from 'node:fs';
import path from 'node:path';
import { parseYaml } from './yaml-parser.mjs';
import { ZoweClient } from './zowe-client.mjs';

const SUPPORTED_MODULES = [
  'zowe_auth',
  'ibm.ibm_zos_core.zos_data_set',
  'zowe_files',
  'ibm.ibm_zos_core.zos_job_submit',
  'ansible.builtin.assert',
  'ansible.builtin.debug'
];

/**
 * Executes an Ansible YAML playbook against a Zowe API ML / z/OSMF endpoint.
 */
export class PlaybookRunner {
  /**
   * @param {{ baseDir: string, defaultEndpoint: string, onEvent?: (evt: object) => Promise<void> | void }} options
   */
  constructor(options) {
    this.baseDir = options.baseDir;
    this.defaultEndpoint = options.defaultEndpoint;
    this.onEvent = options.onEvent ?? null;
  }

  /**
   * Loads and executes a YAML playbook file.
   * @param {string} playbookPath
   * @param {{ hostName?: string, inventoryPath?: string }} [runOptions]
   */
  async runFile(playbookPath, runOptions = {}) {
    const absPath = path.isAbsolute(playbookPath)
      ? playbookPath
      : path.resolve(this.baseDir, playbookPath);
    const yamlText = fs.readFileSync(absPath, 'utf8');
    const plays = parseYaml(yamlText);
    if (!Array.isArray(plays) || plays.length === 0) {
      throw new Error(`Invalid Ansible playbook format in ${playbookPath}`);
    }

    const inventoryVars = loadInventoryVars(
      runOptions.inventoryPath ?? path.join(this.baseDir, 'inventory', 'hosts.yml'),
      runOptions.hostName ?? plays[0].hosts ?? 'zos_lpar1'
    );

    const summary = { plays: [], stats: { ok: 0, changed: 0, unreachable: 0, failed: 0, skipped: 0 } };
    const client = new ZoweClient(this.defaultEndpoint);

    for (const play of plays) {
      const host = String(play.hosts ?? 'zos_lpar1');
      const context = { ...inventoryVars, ...(play.vars ?? {}) };
      await this.#emit({ type: 'play_start', name: play.name ?? 'Unnamed Play', host });

      const tasks = Array.isArray(play.tasks) ? play.tasks : [];
      const taskResults = [];

      for (let i = 0; i < tasks.length; i++) {
        const rawTask = tasks[i];
        const taskName = String(rawTask.name ?? `Task ${i + 1}`);
        const modName = detectModuleName(rawTask);
        const args = resolveTemplates(rawTask[modName] ?? {}, context);
        const zoweCliPreview = formatZoweCliEquivalent(modName, args);

        await this.#emit({
          type: 'task_start',
          index: i + 1,
          total: tasks.length,
          name: taskName,
          module: modName,
          args,
          zoweCliPreview
        });

        let result;
        try {
          result = await executeTaskModule(modName, args, { client, baseDir: this.baseDir, context });
          if (rawTask.register && !['__proto__', 'constructor', 'prototype'].includes(rawTask.register)) {
            context[rawTask.register] = result.data ?? result;
          }
          if (result.changed) {
            summary.stats.changed++;
          } else {
            summary.stats.ok++;
          }
          const taskRecord = {
            host,
            name: taskName,
            module: modName,
            status: result.changed ? 'changed' : 'ok',
            changed: Boolean(result.changed),
            zoweCliPreview,
            result
          };
          taskResults.push(taskRecord);
          await this.#emit({ type: 'task_end', ...taskRecord });
        } catch (err) {
          const ignored = Boolean(rawTask.ignore_errors);
          const failureData = {
            failed: true,
            msg: err.message,
            ...(err.details ?? {})
          };
          if (rawTask.register && !['__proto__', 'constructor', 'prototype'].includes(rawTask.register)) {
            context[rawTask.register] = failureData;
          }
          if (ignored) {
            summary.stats.ok++;
          } else {
            summary.stats.failed++;
          }
          const taskRecord = {
            host,
            name: taskName,
            module: modName,
            status: ignored ? 'ignored' : 'failed',
            changed: false,
            ignored,
            error: err.message,
            zoweCliPreview,
            result: failureData
          };
          taskResults.push(taskRecord);
          await this.#emit({ type: 'task_end', ...taskRecord });
          if (!ignored) {
            break;
          }
        }
      }

      summary.plays.push({ name: play.name, host, tasks: taskResults });
      await this.#emit({ type: 'play_recap', host, stats: { ...summary.stats } });
    }

    return summary;
  }

  async #emit(evt) {
    if (this.onEvent) {
      await this.onEvent(evt);
    }
  }
}

function loadInventoryVars(inventoryPath, targetHost) {
  if (!fs.existsSync(inventoryPath)) {
    return {};
  }
  const inv = parseYaml(fs.readFileSync(inventoryPath, 'utf8'));
  const children = inv?.all?.children ?? {};
  for (const group of Object.values(children)) {
    const hosts = group?.hosts ?? {};
    if (Object.hasOwn(hosts, targetHost)) {
      return { ...(hosts[targetHost] ?? {}) };
    }
  }
  return {};
}

function detectModuleName(task) {
  for (const mod of SUPPORTED_MODULES) {
    if (Object.hasOwn(task, mod)) {
      return mod;
    }
  }
  throw new Error(`Unsupported Ansible module in task "${task.name ?? 'unknown'}"`);
}

/**
 * Recursively resolves `{{ expr }}` template placeholders against task/play context.
 */
export function resolveTemplates(value, context) {
  if (typeof value === 'string') {
    const exactMatch = /^\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}$/.exec(value.trim());
    if (exactMatch) {
      const resolved = lookupPath(context, exactMatch[1]);
      return resolved !== undefined ? resolved : value;
    }
    return value.replace(/\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g, (_, expr) => {
      const resolved = lookupPath(context, expr);
      return resolved !== undefined ? String(resolved) : `{{ ${expr} }}`;
    });
  }
  if (Array.isArray(value)) {
    return value.map((item) => resolveTemplates(item, context));
  }
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = resolveTemplates(v, context);
    }
    return out;
  }
  return value;
}

function lookupPath(obj, dottedPath) {
  return dottedPath.split('.').reduce((acc, part) => {
    if (acc && typeof acc === 'object' && Object.hasOwn(acc, part)) {
      return acc[part];
    }
    return undefined;
  }, obj);
}

async function executeTaskModule(modName, args, env) {
  switch (modName) {
    case 'zowe_auth':
      return runZoweAuth(args, env);
    case 'ibm.ibm_zos_core.zos_data_set':
      return runZosDataset(args, env);
    case 'zowe_files':
      return runZoweFiles(args, env);
    case 'ibm.ibm_zos_core.zos_job_submit':
      return runZosJobSubmit(args, env);
    case 'ansible.builtin.assert':
      return runAssert(args, env);
    case 'ansible.builtin.debug':
      return runDebug(args, env);
    default:
      throw new Error(`No handler for module ${modName}`);
  }
}

async function runZoweAuth(args, { client }) {
  const loginRes = await client.login(args.username ?? 'ZOSUSER');
  return {
    changed: false,
    message: `Authenticated as ${loginRes.username} via Zowe API ML (${args.profile ?? 'zosmf_sim'})`,
    data: {
      authenticated: true,
      username: loginRes.username,
      tokenType: loginRes.tokenType,
      tokenPreview: `${loginRes.token.slice(0, 18)}...`
    }
  };
}

async function runZosDataset(args, { client }) {
  if (!args.name) {
    throw new Error('zos_data_set requires a "name" parameter');
  }
  const name = String(args.name).toUpperCase();
  const desiredState = String(args.state ?? 'present').toLowerCase();
  const existing = await client.listDatasets(name);
  const found = existing.items.some((item) => item.dsname === name);

  if (desiredState === 'absent') {
    if (!found) {
      return { changed: false, message: `Dataset ${name} already absent (idempotent)` };
    }
    await client.deleteDatasetOrMember(name);
    return { changed: true, message: `Deleted dataset ${name}` };
  }

  if (found) {
    return {
      changed: false,
      message: `Dataset ${name} already exists (idempotent ok)`,
      data: { name, state: 'present' }
    };
  }

  const created = await client.createDataset(name, {
    type: args.type ?? 'pds',
    space_primary: args.space_primary ?? 5,
    space_type: args.space_type ?? 'trk',
    record_format: args.record_format ?? 'FB',
    record_length: args.record_length ?? 80
  });
  return {
    changed: true,
    message: `Allocated ${created.dstype} ${created.dsname} (RECFM=${created.recfm}, LRECL=${created.lrecl})`,
    data: created
  };
}

async function runZoweFiles(args, { client, baseDir }) {
  const action = String(args.action ?? 'upload').toLowerCase();
  if (action !== 'upload') {
    throw new Error(`Unsupported zowe_files action: ${action}`);
  }
  if (!args.src || !args.dest) {
    throw new Error('zowe_files upload requires both "src" and "dest" parameters');
  }
  const srcPath = path.isAbsolute(args.src) ? args.src : path.resolve(baseDir, args.src);
  const content = fs.readFileSync(srcPath, 'utf8');
  const dest = String(args.dest).toUpperCase();

  let currentRemote = null;
  try {
    currentRemote = await client.readDatasetContent(dest);
  } catch (err) {
    if (err.statusCode !== 404) {
      throw err;
    }
  }

  if (currentRemote === content) {
    return {
      changed: false,
      message: `Member ${dest} already up-to-date (idempotent ok)`,
      data: { dest, bytes: Buffer.byteLength(content, 'utf8') }
    };
  }

  const res = await client.uploadDatasetContent(dest, content);
  return {
    changed: true,
    message: `Uploaded ${args.src} -> ${dest} (${res.bytes} bytes)`,
    data: res
  };
}

async function runZosJobSubmit(args, { client }) {
  const submitted = await client.submitJobFromDataset(args.src);
  const spoolFiles = await client.getJobSpoolFiles(submitted.jobname, submitted.jobid);

  const spoolContent = {};
  for (const sf of spoolFiles) {
    spoolContent[sf.ddname] = await client.getJobSpoolRecords(submitted.jobname, submitted.jobid, sf.id);
  }

  const sysoutLines = spoolContent.SYSOUT ? spoolContent.SYSOUT.split(/\r?\n/) : [];
  const data = {
    job_id: submitted.jobid,
    job_name: submitted.jobname,
    ret_code: submitted.retcode,
    status: submitted.status,
    error_summary: submitted.errorSummary ?? '',
    spool_dds: spoolFiles.map((s) => `${s.ddname}(${s.id})`),
    sysout: sysoutLines,
    jesmsglg: spoolContent.JESMSGLG ? spoolContent.JESMSGLG.split(/\r?\n/) : []
  };

  if (submitted.retcode !== 'CC 0000') {
    const err = new Error(`Job ${submitted.jobname}(${submitted.jobid}) ended with ${submitted.retcode}: ${submitted.errorSummary}`);
    err.details = data;
    throw err;
  }

  return {
    changed: true,
    message: `Submitted ${submitted.jobname}(${submitted.jobid}) -> ${submitted.retcode}`,
    data
  };
}

function runAssert(args, { context }) {
  const conditions = Array.isArray(args.that) ? args.that : [args.that];
  for (const expr of conditions) {
    if (!evaluateSimpleCondition(String(expr), context)) {
      throw new Error(args.fail_msg ?? `Assertion failed: ${expr}`);
    }
  }
  return {
    changed: false,
    message: args.success_msg ?? 'All assertions passed'
  };
}

function runDebug(args, { context }) {
  if (args.var) {
    const val = lookupPath(context, String(args.var));
    return {
      changed: false,
      message: `${args.var}`,
      debugOutput: val
    };
  }
  return {
    changed: false,
    message: String(args.msg ?? ''),
    debugOutput: args.msg ?? ''
  };
}

function evaluateSimpleCondition(expr, context) {
  const eqMatch = /^([a-zA-Z0-9_.]+)\s*==\s*["'](.+)["']$/.exec(expr.trim());
  if (eqMatch) {
    return String(lookupPath(context, eqMatch[1])) === eqMatch[2];
  }
  const neqMatch = /^([a-zA-Z0-9_.]+)\s*!=\s*["'](.+)["']$/.exec(expr.trim());
  if (neqMatch) {
    return String(lookupPath(context, neqMatch[1])) !== neqMatch[2];
  }
  return Boolean(lookupPath(context, expr.trim()));
}

/**
 * Generates a realistic Zowe CLI command equivalent for presentation clarity.
 */
export function formatZoweCliEquivalent(modName, args) {
  switch (modName) {
    case 'zowe_auth':
      return `zowe auth login apiml --host 127.0.0.1 --port 7554 --user ${args.username ?? 'ZOSUSER'}`;
    case 'ibm.ibm_zos_core.zos_data_set': {
      const typeFlag = String(args.type ?? 'pds').toLowerCase();
      return `zowe zos-files create data-set-${typeFlag} "${args.name}" --rf ${args.record_format ?? 'FB'} --rl ${args.record_length ?? 80}`;
    }
    case 'zowe_files':
      return `zowe zos-files upload file-to-data-set "${args.src}" "${args.dest}"`;
    case 'ibm.ibm_zos_core.zos_job_submit':
      return `zowe zos-jobs submit data-set "${args.src}" --wait-for-output --view-all-spool-content`;
    case 'ansible.builtin.assert':
      return `(Ansible control-node assertion on z/OSMF job return code)`;
    case 'ansible.builtin.debug':
      return `(Ansible control-node debug output from JES2 spool)`;
    default:
      return '';
  }
}
