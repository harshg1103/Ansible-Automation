import fs from 'node:fs';
import path from 'node:path';

/**
 * Simulated z/OS mainframe DASD catalog and JES2 job spool store.
 */
export class MainframeStore {
  /**
   * @param {{ stateFilePath?: string | null }} [options]
   */
  constructor(options = {}) {
    this.stateFilePath = options.stateFilePath ?? null;
    this.datasets = new Map();
    this.jobs = new Map();
    this.nextJobNumber = 101;
    if (this.stateFilePath && !options.skipLoad) {
      this.load();
    }
  }

  /**
   * Resets all datasets, jobs, and job numbering to a clean initial state.
   */
  reset() {
    this.datasets.clear();
    this.jobs.clear();
    this.nextJobNumber = 101;
    if (this.stateFilePath && fs.existsSync(this.stateFilePath)) {
      fs.unlinkSync(this.stateFilePath);
    }
  }

  /**
   * Persists current DASD and JES2 state to disk if a stateFilePath is configured.
   */
  save() {
    if (!this.stateFilePath) {
      return;
    }
    const dir = path.dirname(this.stateFilePath);
    fs.mkdirSync(dir, { recursive: true });
    const payload = {
      nextJobNumber: this.nextJobNumber,
      datasets: Object.fromEntries(this.datasets),
      jobs: Object.fromEntries(this.jobs)
    };
    fs.writeFileSync(this.stateFilePath, JSON.stringify(payload, null, 2), 'utf8');
  }

  /**
   * Loads persisted state from disk if present.
   */
  load() {
    if (!this.stateFilePath || !fs.existsSync(this.stateFilePath)) {
      return;
    }
    const raw = fs.readFileSync(this.stateFilePath, 'utf8');
    const parsed = JSON.parse(raw);
    this.nextJobNumber = parsed.nextJobNumber ?? 101;
    this.datasets = new Map(Object.entries(parsed.datasets ?? {}));
    this.jobs = new Map(Object.entries(parsed.jobs ?? {}));
  }

  /**
   * Lists datasets matching a z/OS dslevel pattern (supports trailing or internal *).
   * @param {string} dslevel
   */
  listDatasets(dslevel = '*') {
    const regex = patternToRegex(dslevel.toUpperCase());
    const items = [];
    for (const ds of this.datasets.values()) {
      if (regex.test(ds.dsname)) {
        items.push({
          dsname: ds.dsname,
          dsorg: ds.dsorg,
          recfm: ds.recfm,
          lrecl: ds.lrecl,
          vol: ds.volser,
          memberCount: ds.members ? Object.keys(ds.members).length : 0
        });
      }
    }
    return items.sort((a, b) => a.dsname.localeCompare(b.dsname));
  }

  /**
   * Creates a sequential (PS) or partitioned (PDS/PDSE) dataset.
   * @param {string} rawName
   * @param {object} spec
   */
  createDataset(rawName, spec = {}) {
    const dsname = normalizeDatasetName(rawName);
    if (!dsname || dsname.includes('(')) {
      throw new StoreError(400, `Invalid dataset name for allocation: ${rawName}`);
    }
    if (this.datasets.has(dsname)) {
      throw new StoreError(409, `Dataset ${dsname} already exists on volume ZOW001`);
    }
    const dsorg = resolveDsorg(spec.dsorg ?? spec.type ?? 'PO');
    const record = {
      dsname,
      dsorg,
      dstype: dsorg === 'PS' ? 'SEQ' : (String(spec.type ?? '').toUpperCase() === 'PDSE' ? 'LIBRARY' : 'PDS'),
      recfm: (spec.recfm ?? spec.record_format ?? 'FB').toUpperCase(),
      lrecl: Number(spec.lrecl ?? spec.record_length ?? 80),
      primary: Number(spec.primary ?? spec.space_primary ?? 5),
      alcunit: (spec.alcunit ?? spec.space_type ?? 'TRK').toUpperCase(),
      volser: 'ZOW001',
      createdAt: new Date().toISOString(),
      members: dsorg === 'PS' ? null : {},
      content: dsorg === 'PS' ? '' : null
    };
    this.datasets.set(dsname, record);
    this.save();
    return { ...record };
  }

  /**
   * Lists members in a partitioned dataset.
   * @param {string} rawDsname
   */
  listMembers(rawDsname) {
    const dsname = normalizeDatasetName(rawDsname);
    const ds = this.datasets.get(dsname);
    if (!ds) {
      throw new StoreError(404, `Dataset ${dsname} not found`);
    }
    if (ds.dsorg === 'PS' || !ds.members) {
      throw new StoreError(400, `Dataset ${dsname} is sequential and has no members`);
    }
    return Object.keys(ds.members)
      .sort()
      .map((member) => ({ member, sizeLines: ds.members[member].split(/\r?\n/).length }));
  }

  /**
   * Writes content to a PDS member or sequential dataset.
   * @param {string} rawTarget
   * @param {string} content
   */
  writeDatasetContent(rawTarget, content) {
    const { dsname, member } = parseDatasetTarget(rawTarget);
    const ds = this.datasets.get(dsname);
    if (!ds) {
      throw new StoreError(404, `Dataset ${dsname} does not exist. Provision it before uploading.`);
    }
    if (member) {
      if (ds.dsorg === 'PS' || !ds.members) {
        throw new StoreError(400, `Dataset ${dsname} is sequential; cannot write member (${member})`);
      }
      const normalizedMember = member.toUpperCase();
      const existed = Object.hasOwn(ds.members, normalizedMember);
      const changed = !existed || ds.members[normalizedMember] !== content;
      ds.members[normalizedMember] = content;
      this.save();
      return { dsname, member: normalizedMember, changed, bytes: Buffer.byteLength(content, 'utf8') };
    }
    if (ds.dsorg !== 'PS') {
      throw new StoreError(400, `Dataset ${dsname} is partitioned; specify a member like ${dsname}(MEMBER)`);
    }
    const changed = ds.content !== content;
    ds.content = content;
    this.save();
    return { dsname, member: null, changed, bytes: Buffer.byteLength(content, 'utf8') };
  }

  /**
   * Reads content from a PDS member or sequential dataset.
   * @param {string} rawTarget
   */
  readDatasetContent(rawTarget) {
    const { dsname, member } = parseDatasetTarget(rawTarget);
    const ds = this.datasets.get(dsname);
    if (!ds) {
      throw new StoreError(404, `Dataset ${dsname} not found`);
    }
    if (member) {
      const key = member.toUpperCase();
      if (!ds.members || !Object.hasOwn(ds.members, key)) {
        throw new StoreError(404, `Member ${key} not found in ${dsname}`);
      }
      return ds.members[key];
    }
    if (ds.dsorg !== 'PS') {
      throw new StoreError(400, `Specify a member name to read partitioned dataset ${dsname}`);
    }
    return ds.content ?? '';
  }

  /**
   * Deletes a dataset or a PDS member.
   * @param {string} rawTarget
   */
  deleteDatasetOrMember(rawTarget) {
    const { dsname, member } = parseDatasetTarget(rawTarget);
    const ds = this.datasets.get(dsname);
    if (!ds) {
      throw new StoreError(404, `Dataset ${dsname} not found`);
    }
    if (member) {
      const key = member.toUpperCase();
      if (!ds.members || !Object.hasOwn(ds.members, key)) {
        throw new StoreError(404, `Member ${key} not found in ${dsname}`);
      }
      delete ds.members[key];
      this.save();
      return { dsname, member: key, deleted: true };
    }
    this.datasets.delete(dsname);
    this.save();
    return { dsname, member: null, deleted: true };
  }

  /**
   * Submits JCL (either inline text or from a dataset target) to simulated JES2.
   * @param {{ jclText?: string, datasetRef?: string, owner?: string }} input
   */
  submitJob(input) {
    let jclText = input.jclText ?? '';
    let sourceDesc = 'INLINE';
    if (input.datasetRef) {
      const cleaned = input.datasetRef.replace(/^\/\//, '').replace(/^'|'$/g, '');
      jclText = this.readDatasetContent(cleaned);
      sourceDesc = cleaned.toUpperCase();
    }
    if (!jclText.trim()) {
      throw new StoreError(400, 'Cannot submit empty JCL payload');
    }

    const jobid = `JOB${String(this.nextJobNumber++).padStart(5, '0')}`;
    const jobname = extractJobName(jclText);
    const owner = (input.owner ?? 'ZOSUSER').toUpperCase();
    const execution = executeSimulatedJcl(jclText, jobname, jobid, owner, this.datasets);

    const jobRecord = {
      jobid,
      jobname,
      owner,
      type: 'JOB',
      status: 'OUTPUT',
      class: 'A',
      subsystem: 'JES2',
      retcode: execution.retcode,
      errorSummary: execution.errorSummary,
      source: sourceDesc,
      submittedAt: new Date().toISOString(),
      spoolFiles: execution.spoolFiles
    };
    this.jobs.set(jobid, jobRecord);
    this.save();
    return summarizeJob(jobRecord);
  }

  /**
   * Lists submitted jobs optionally filtered by owner or prefix.
   */
  listJobs(filter = {}) {
    const ownerFilter = filter.owner ? filter.owner.toUpperCase() : null;
    const prefixFilter = filter.prefix && filter.prefix !== '*' ? filter.prefix.toUpperCase().replace(/\*$/, '') : null;
    const results = [];
    for (const job of this.jobs.values()) {
      if (ownerFilter && ownerFilter !== '*' && job.owner !== ownerFilter) {
        continue;
      }
      if (prefixFilter && !job.jobname.startsWith(prefixFilter)) {
        continue;
      }
      results.push(summarizeJob(job));
    }
    return results;
  }

  /**
   * Retrieves a single job summary by jobname + jobid (or jobid alone).
   */
  getJob(jobid, jobname = null) {
    const job = this.jobs.get(jobid.toUpperCase());
    if (!job || (jobname && job.jobname !== jobname.toUpperCase())) {
      throw new StoreError(404, `Job ${jobname ? `${jobname}/` : ''}${jobid} not found`);
    }
    return summarizeJob(job);
  }

  /**
   * Lists spool DD entries for a job.
   */
  getJobSpoolFiles(jobid, jobname = null) {
    const job = this.jobs.get(jobid.toUpperCase());
    if (!job || (jobname && job.jobname !== jobname.toUpperCase())) {
      throw new StoreError(404, `Job ${jobname ? `${jobname}/` : ''}${jobid} not found`);
    }
    return job.spoolFiles.map((sf) => ({
      id: sf.id,
      ddname: sf.ddname,
      stepname: sf.stepname,
      procstep: sf.procstep,
      'record-count': sf.records.length,
      'byte-count': Buffer.byteLength(sf.records.join('\n'), 'utf8'),
      jobid: job.jobid,
      jobname: job.jobname
    }));
  }

  /**
   * Returns raw spool text for a job spool file ID.
   */
  getJobSpoolRecords(jobid, spoolId, jobname = null) {
    const job = this.jobs.get(jobid.toUpperCase());
    if (!job || (jobname && job.jobname !== jobname.toUpperCase())) {
      throw new StoreError(404, `Job ${jobname ? `${jobname}/` : ''}${jobid} not found`);
    }
    const sf = job.spoolFiles.find((item) => String(item.id) === String(spoolId));
    if (!sf) {
      throw new StoreError(404, `Spool file ID ${spoolId} not found for ${job.jobid}`);
    }
    return sf.records.join('\n');
  }
}

export class StoreError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
  }
}

/**
 * Normalizes a dataset name (uppercase, trims quotes/slashes).
 */
export function normalizeDatasetName(raw) {
  return String(raw ?? '')
    .trim()
    .replace(/^\/\//, '')
    .replace(/^'|'$/g, '')
    .toUpperCase();
}

/**
 * Splits `DSNAME(MEMBER)` into `{ dsname, member }`.
 */
export function parseDatasetTarget(raw) {
  const cleaned = normalizeDatasetName(raw);
  const match = /^([A-Z0-9@#$.]+)\(([A-Z0-9@#$]+)\)$/.exec(cleaned);
  if (match) {
    return { dsname: match[1], member: match[2] };
  }
  return { dsname: cleaned, member: null };
}

function resolveDsorg(rawType) {
  const upper = String(rawType ?? 'PO').toUpperCase();
  if (upper === 'PS' || upper === 'SEQ' || upper === 'SEQUENTIAL') {
    return 'PS';
  }
  return 'PO';
}

function patternToRegex(pattern) {
  const collapsed = pattern.replace(/\*+/g, '*');
  const escaped = collapsed
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`);
}

function summarizeJob(job) {
  return {
    jobid: job.jobid,
    jobname: job.jobname,
    owner: job.owner,
    type: job.type,
    status: job.status,
    class: job.class,
    subsystem: job.subsystem,
    retcode: job.retcode,
    errorSummary: job.errorSummary,
    submittedAt: job.submittedAt
  };
}

function extractJobName(jclText) {
  const firstJobLine = jclText
    .split(/\r?\n/)
    .find((line) => /^\/\/[A-Z0-9@#$]{1,8}\s+JOB\b/i.test(line));
  if (!firstJobLine) {
    return 'ANONJOB';
  }
  const match = /^\/\/([A-Z0-9@#$]{1,8})\s+JOB\b/i.exec(firstJobLine);
  return match ? match[1].toUpperCase() : 'ANONJOB';
}

/**
 * Simulates JCL validation, DD dataset resolution, and COBOL DISPLAY execution.
 */
function executeSimulatedJcl(jclText, jobname, jobid, owner, datasets) {
  const lines = jclText.split(/\r?\n/);
  const nowTime = new Date().toISOString().slice(11, 19);
  const ddReferences = parseDdReferences(lines);
  const missingErrors = [];
  const pendingLoadWrites = [];
  let cobolSource = null;

  for (const ref of ddReferences) {
    const { dsname, member } = parseDatasetTarget(ref.dsn);
    const ds = datasets.get(dsname);
    if (!ds) {
      missingErrors.push(`IEF212I ${jobname} ${ref.step} ${ref.ddname} - DATA SET ${dsname} NOT FOUND`);
      continue;
    }
    const isOutputLoadLib = ref.ddname.includes('SYSLMOD');
    if (member && !isOutputLoadLib) {
      if (!ds.members || !Object.hasOwn(ds.members, member)) {
        missingErrors.push(`IEF212I ${jobname} ${ref.step} ${ref.ddname} - MEMBER ${member} NOT IN ${dsname}`);
        continue;
      }
      if (ref.ddname.includes('SYSIN')) {
        cobolSource = ds.members[member];
      }
    } else if (isOutputLoadLib && member && ds.members) {
      pendingLoadWrites.push({ ds, member });
    }
  }

  const jesJcl = lines.map((line, idx) => `${String(idx + 1).padStart(6, ' ')} ${line}`);

  if (missingErrors.length > 0) {
    const jesMsgLg = [
      `1                   J E S 2  J O B  L O G  --  S Y S T E M  S Y S 1`,
      ` `,
      `${nowTime} ${jobid}  $HASP373 ${jobname} STARTED - INIT 1 - CLASS A - SYS SYS1`,
      `${nowTime} ${jobid}  ${missingErrors[0]}`,
      `${nowTime} ${jobid}  IEF453I ${jobname} - JOB FAILED - JCL ERROR - TIME=${nowTime}`,
      `${nowTime} ${jobid}  $HASP395 ${jobname} ENDED - RC=JCL ERROR`
    ];
    const jesSysMsg = [
      `ICH70001I ${owner}  LAST ACCESS AT ${nowTime}`,
      ...missingErrors,
      `IEF472I ${jobname} STEP1 - COMPLETION CODE - SYSTEM=000 USER=0000 REASON=00000000`
    ];
    return {
      retcode: 'JCL ERROR',
      errorSummary: missingErrors.join('; '),
      spoolFiles: [
        { id: 2, ddname: 'JESMSGLG', stepname: 'JES2', procstep: '', records: jesMsgLg },
        { id: 3, ddname: 'JESJCL', stepname: 'JES2', procstep: '', records: jesJcl },
        { id: 4, ddname: 'JESYSMSG', stepname: 'JES2', procstep: '', records: jesSysMsg }
      ]
    };
  }

  for (const write of pendingLoadWrites) {
    write.ds.members[write.member] = `<COMPILED LOAD MODULE FROM ${jobname}/${jobid}>`;
  }

  const sysoutLines = cobolSource
    ? evaluateCobolDisplays(cobolSource)
    : [`IEF142I ${jobname} STEP1 - STEP WAS EXECUTED - COND CODE 0000`];

  const jesMsgLg = [
    `1                   J E S 2  J O B  L O G  --  S Y S T E M  S Y S 1`,
    ` `,
    `${nowTime} ${jobid}  $HASP373 ${jobname} STARTED - INIT 1 - CLASS A - SYS SYS1`,
    `${nowTime} ${jobid}  IEF403I ${jobname} - STARTED - TIME=${nowTime}`,
    `${nowTime} ${jobid}  IEF404I ${jobname} - ENDED - TIME=${nowTime}`,
    `${nowTime} ${jobid}  $HASP395 ${jobname} ENDED - RC=0000`
  ];
  const jesSysMsg = [
    `ICH70001I ${owner}  LAST ACCESS AT ${nowTime}`,
    `IEF142I ${jobname} COBOL STEP1 - STEP WAS EXECUTED - COND CODE 0000`,
    `IEF142I ${jobname} LKED STEP1 - STEP WAS EXECUTED - COND CODE 0000`,
    `IEF142I ${jobname} GO STEP1 - STEP WAS EXECUTED - COND CODE 0000`
  ];

  return {
    retcode: 'CC 0000',
    errorSummary: null,
    spoolFiles: [
      { id: 2, ddname: 'JESMSGLG', stepname: 'JES2', procstep: '', records: jesMsgLg },
      { id: 3, ddname: 'JESJCL', stepname: 'JES2', procstep: '', records: jesJcl },
      { id: 4, ddname: 'JESYSMSG', stepname: 'JES2', procstep: '', records: jesSysMsg },
      { id: 104, ddname: 'SYSOUT', stepname: 'GO', procstep: 'STEP1', records: sysoutLines }
    ]
  };
}

function parseDdReferences(lines) {
  const refs = [];
  let currentStep = 'STEP1';
  for (const line of lines) {
    if (line.startsWith('//*')) {
      continue;
    }
    const execMatch = /^\/\/([A-Z0-9@#$]{1,8})\s+EXEC\b/i.exec(line);
    if (execMatch) {
      currentStep = execMatch[1].toUpperCase();
      continue;
    }
    const ddMatch = /^\/\/([A-Z0-9@#$.]{1,17})\s+DD\b.*DSN=([^,\s]+)/i.exec(line);
    if (ddMatch) {
      refs.push({
        step: currentStep,
        ddname: ddMatch[1].toUpperCase(),
        dsn: ddMatch[2].toUpperCase()
      });
    }
  }
  return refs;
}

/**
 * Extracts WORKING-STORAGE literal values and evaluates DISPLAY statements in COBOL source.
 */
function evaluateCobolDisplays(cobolSource) {
  const vars = new Map();
  const lines = cobolSource.split(/\r?\n/);
  const fullText = lines
    .filter((line) => line.length < 7 || line[6] !== '*')
    .join(' ');

  const valuePattern = /01\s+([A-Z0-9-]+)\s+PIC\s+X\(\d+\)\s+VALUE\s+"([^"]*)"/gi;
  for (const match of fullText.matchAll(valuePattern)) {
    vars.set(match[1].toUpperCase(), match[2]);
  }

  const output = [];
  const displayPattern = /DISPLAY\s+(?:"([^"]*)"|([A-Z0-9-]+))\s*\./gi;
  for (const match of fullText.matchAll(displayPattern)) {
    if (match[1] !== undefined) {
      output.push(match[1]);
    } else if (match[2]) {
      const key = match[2].toUpperCase();
      output.push(vars.get(key) ?? `<${key}>`);
    }
  }

  return output.length > 0 ? output : ['COBOL PROGRAM EXECUTED WITH ZERO OUTPUT LINES'];
}
