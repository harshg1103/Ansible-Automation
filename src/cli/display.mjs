const USE_COLOR = process.stdout.isTTY && !process.env.NO_COLOR;

export const c = {
  reset: USE_COLOR ? '\x1b[0m' : '',
  bold: USE_COLOR ? '\x1b[1m' : '',
  dim: USE_COLOR ? '\x1b[2m' : '',
  cyan: USE_COLOR ? '\x1b[36m' : '',
  green: USE_COLOR ? '\x1b[32m' : '',
  yellow: USE_COLOR ? '\x1b[33m' : '',
  red: USE_COLOR ? '\x1b[31m' : '',
  magenta: USE_COLOR ? '\x1b[35m' : '',
  blue: USE_COLOR ? '\x1b[34m' : ''
};

export const VIVA_STEP_NOTES = {
  zowe_auth:
    'Ansible authenticates ONCE against Zowe API Mediation Layer (API ML) to obtain a short-lived JWT token (SSO across z/OSMF services).',
  'ibm.ibm_zos_core.zos_data_set':
    'Ansible checks DASD first for idempotency: allocates the dataset only if missing ("changed"), otherwise reports "ok" without recreating it.',
  zowe_files:
    'Local COBOL/JCL source is transferred through Zowe REST Files API into a z/OS Partitioned Dataset (PDS) member.',
  'ibm.ibm_zos_core.zos_job_submit':
    'Ansible submits JCL via Zowe z/OSMF REST Jobs API into JES2, polls until OUTPUT, and collects SYSOUT/JESMSGLG spool DDs.',
  'ansible.builtin.assert':
    'Automated quality gate: Ansible verifies the JES2 return code is CC 0000 before marking the deployment successful.',
  'ansible.builtin.debug':
    'Surfaces the live mainframe COBOL SYSOUT report directly back in the DevOps control-node log.'
};

export function renderArchitectureDiagram(port) {
  return [
    `${c.bold}${c.cyan}╔══════════════════════════════════════════════════════════════════════════════╗${c.reset}`,
    `${c.bold}${c.cyan}║             ANSIBLE AUTOMATION IN ZOWE — LOCAL SIMULATION ARCHITECTURE       ║${c.reset}`,
    `${c.bold}${c.cyan}╚══════════════════════════════════════════════════════════════════════════════╝${c.reset}`,
    '',
    `  ${c.bold}[1] Ansible Control Node${c.reset} (YAML Playbook + Inventory)`,
    `        │  ${c.dim}Executes ibm.ibm_zos_core / Zowe tasks idempotently${c.reset}`,
    `        ▼`,
    `  ${c.bold}[2] Zowe CLI / REST Client${c.reset} (zowe.config.json Team Profile)`,
    `        │  ${c.dim}HTTPS/HTTP + apimlAuthenticationToken (JWT)${c.reset}`,
    `        ▼`,
    `  ${c.bold}[3] Zowe API Mediation Layer (API ML)${c.reset}  ${c.green}http://127.0.0.1:${port}${c.reset}`,
    `        │  ${c.dim}Routes /api/v1/gateway/auth -> /zosmf/restfiles & /zosmf/restjobs${c.reset}`,
    `        ▼`,
    `  ${c.bold}[4] z/OSMF REST API + z/OS Mainframe (SYS1 / JES2)${c.reset}`,
    `        ├── ${c.yellow}DASD Storage${c.reset} : Partitioned Datasets (COBOL, JCL, LOAD)`,
    `        └── ${c.yellow}JES2 Spool${c.reset}   : Job Queue, JESMSGLG, JESJCL, SYSOUT`,
    ''
  ].join('\n');
}

export function renderPlayBanner(name, host) {
  const line = `PLAY [${name}] (${host}) `;
  return `\n${c.bold}${c.blue}${line}${'*'.repeat(Math.max(10, 78 - line.length))}${c.reset}`;
}

export function renderTaskHeader(evt) {
  const title = `TASK [${evt.index}/${evt.total}: ${evt.name}] `;
  const lines = [
    `\n${c.bold}${title}${'*'.repeat(Math.max(8, 78 - title.length))}${c.reset}`,
    `  ${c.dim}Module   :${c.reset} ${c.magenta}${evt.module}${c.reset}`
  ];
  if (evt.zoweCliPreview) {
    lines.push(`  ${c.dim}Zowe CLI :${c.reset} ${c.cyan}${evt.zoweCliPreview}${c.reset}`);
  }
  const note = VIVA_STEP_NOTES[evt.module];
  if (note) {
    lines.push(`  ${c.dim}Viva Note:${c.reset} ${note}`);
  }
  return lines.join('\n');
}

export function renderHttpTrace(entry) {
  const statusColor = entry.statusCode >= 400 ? c.red : c.green;
  return `  ${c.dim}[API ML -> z/OSMF ${entry.timestamp}]${c.reset} ${entry.method.padEnd(6)} ${entry.url} -> ${statusColor}${entry.statusCode}${c.reset}`;
}

export function renderTaskResult(evt) {
  const host = evt.host ?? 'zos_lpar1';
  if (evt.status === 'changed') {
    return `  ${c.yellow}changed: [${host}] => ${evt.result.message}${c.reset}`;
  }
  if (evt.status === 'ok') {
    const lines = [`  ${c.green}ok: [${host}] => ${evt.result.message}${c.reset}`];
    if (evt.result.debugOutput !== undefined) {
      lines.push(...formatDebugOutput(evt.result.debugOutput));
    }
    return lines.join('\n');
  }
  if (evt.status === 'ignored') {
    return `  ${c.red}failed: [${host}] => ${evt.error}${c.reset}\n  ${c.cyan}...ignoring (ignore_errors: true)${c.reset}`;
  }
  return `  ${c.red}fatal: [${host}]: FAILED! => ${evt.error}${c.reset}`;
}

function formatDebugOutput(output) {
  if (Array.isArray(output)) {
    return [
      `  ${c.cyan}┌─ JES2 SYSOUT / DEBUG OUTPUT ───────────────────────────────────┐${c.reset}`,
      ...output.map((line) => `  ${c.cyan}│${c.reset} ${line}`),
      `  ${c.cyan}└────────────────────────────────────────────────────────────────┘${c.reset}`
    ];
  }
  return [`  ${c.cyan}msg: ${String(output)}${c.reset}`];
}

export function renderPlayRecap(host, stats) {
  return [
    `\n${c.bold}PLAY RECAP ${'*'.repeat(67)}${c.reset}`,
    `${host.padEnd(22)} : ${c.green}ok=${stats.ok}${c.reset}  ${c.yellow}changed=${stats.changed}${c.reset}  unreachable=${stats.unreachable}  ${stats.failed > 0 ? c.red : c.reset}failed=${stats.failed}${c.reset}  skipped=${stats.skipped}`
  ].join('\n');
}

export function renderMainframeSnapshot(store) {
  const datasets = store.listDatasets('*');
  const jobs = store.listJobs();
  const lines = [
    `\n${c.bold}${c.cyan}=== SIMULATED z/OS MAINFRAME STATE (SYS1 / JES2) ===${c.reset}`,
    `${c.bold}DASD Datasets (${datasets.length}):${c.reset}`
  ];

  if (datasets.length === 0) {
    lines.push(`  ${c.dim}(empty — no datasets allocated yet)${c.reset}`);
  } else {
    for (const ds of datasets) {
      const members = ds.dsorg === 'PO' ? store.listMembers(ds.dsname).map((m) => m.member).join(', ') : '(sequential)';
      lines.push(`  • ${c.yellow}${ds.dsname}${c.reset} [${ds.dsorg}, ${ds.recfm}, LRECL=${ds.lrecl}, VOL=${ds.vol}] -> Members: ${members || 'none'}`);
    }
  }

  lines.push(`\n${c.bold}JES2 Job Queue (${jobs.length}):${c.reset}`);
  if (jobs.length === 0) {
    lines.push(`  ${c.dim}(no jobs submitted yet)${c.reset}`);
  } else {
    for (const job of jobs) {
      const rcColor = job.retcode === 'CC 0000' ? c.green : c.red;
      lines.push(`  • ${job.jobid}  ${job.jobname.padEnd(8)}  OWNER=${job.owner}  STATUS=${job.status}  ${rcColor}${job.retcode}${c.reset}`);
    }
  }
  return lines.join('\n');
}
