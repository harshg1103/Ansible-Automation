import http from 'node:http';
import crypto from 'node:crypto';
import { StoreError } from './mainframe-store.mjs';

/**
 * Local HTTP server simulating Zowe API Mediation Layer (API ML) + z/OSMF REST APIs.
 */
export class MockZoweServer {
  /**
   * @param {import('./mainframe-store.mjs').MainframeStore} store
   * @param {{ port?: number, host?: string, onRequestLog?: (entry: object) => void }} [options]
   */
  constructor(store, options = {}) {
    this.store = store;
    this.host = options.host ?? '127.0.0.1';
    this.requestedPort = options.port ?? 0;
    this.onRequestLog = options.onRequestLog ?? null;
    this.activeTokens = new Set();
    this.requestHistory = [];
    this.server = null;
    this.port = null;
  }

  /**
   * Starts listening on the configured host/port and resolves with `{ url, port }`.
   */
  async start() {
    if (this.server) {
      return { url: this.getBaseUrl(), port: this.port };
    }
    this.server = http.createServer((req, res) => {
      this.#handleRequest(req, res).catch((err) => {
        const status = err instanceof StoreError ? err.statusCode : 500;
        this.#sendJson(req, res, status, {
          rc: status,
          message: err.message ?? 'Internal simulated z/OSMF error'
        });
      });
    });

    await new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.requestedPort, this.host, () => {
        const address = this.server.address();
        this.port = typeof address === 'object' && address ? address.port : this.requestedPort;
        resolve();
      });
    });
    return { url: this.getBaseUrl(), port: this.port };
  }

  /**
   * Stops the HTTP server cleanly.
   */
  async stop() {
    if (!this.server) {
      return;
    }
    await new Promise((resolve, reject) => {
      this.server.close((err) => (err ? reject(err) : resolve()));
    });
    this.server = null;
    this.port = null;
  }

  getBaseUrl() {
    return `http://${this.host}:${this.port}`;
  }

  async #handleRequest(req, res) {
    const parsedUrl = new URL(req.url, this.getBaseUrl());
    const pathname = parsedUrl.pathname;
    const method = req.method ?? 'GET';

    // 1. Zowe API ML Gateway Status
    if (method === 'GET' && pathname === '/api/v1/gateway/status') {
      return this.#sendJson(req, res, 200, {
        status: 'UP',
        gateway: 'Zowe API Mediation Layer (Simulated)',
        version: '2.18.0-sim',
        services: [
          { serviceId: 'ibmzosmf', status: 'UP', basePath: '/zosmf' },
          { serviceId: 'files', status: 'UP', basePath: '/zosmf/restfiles' },
          { serviceId: 'jobs', status: 'UP', basePath: '/zosmf/restjobs' }
        ]
      });
    }

    // 2. Zowe API ML Authentication (JWT issuance)
    if (method === 'POST' && pathname === '/api/v1/gateway/auth/login') {
      const rawBody = await readBody(req);
      const username = extractUsername(req.headers.authorization, rawBody);
      if (!username) {
        return this.#sendJson(req, res, 401, { message: 'Missing username for API ML authentication' });
      }
      const token = buildMockJwt(username);
      this.activeTokens.add(token);
      res.setHeader('Set-Cookie', `apimlAuthenticationToken=${token}; Path=/; HttpOnly`);
      return this.#sendJson(req, res, 200, {
        authenticated: true,
        username: username.toUpperCase(),
        tokenType: 'apimlAuthenticationToken',
        token
      });
    }

    // 3. Enforce API ML token on z/OSMF routes
    if (pathname.startsWith('/zosmf/')) {
      const token = extractToken(req.headers);
      if (!token || !this.activeTokens.has(token)) {
        return this.#sendJson(req, res, 401, {
          message: 'Unauthorized: valid Zowe API ML token required (call /api/v1/gateway/auth/login first)'
        });
      }
    }

    // 4. z/OSMF Datasets & Files API
    if (pathname === '/zosmf/restfiles/ds' && method === 'GET') {
      const dslevel = parsedUrl.searchParams.get('dslevel') ?? '*';
      const items = this.store.listDatasets(dslevel);
      return this.#sendJson(req, res, 200, { items, returnedRows: items.length });
    }

    const memberListMatch = /^\/zosmf\/restfiles\/ds\/([^/]+)\/member$/.exec(pathname);
    if (memberListMatch && method === 'GET') {
      const dsname = safeDecodeURIComponent(memberListMatch[1]);
      const items = this.store.listMembers(dsname);
      return this.#sendJson(req, res, 200, { items, returnedRows: items.length });
    }

    const dsMatch = /^\/zosmf\/restfiles\/ds\/([^/]+)$/.exec(pathname);
    if (dsMatch) {
      const target = safeDecodeURIComponent(dsMatch[1]);
      if (method === 'POST') {
        const body = parseJsonBody(await readBody(req));
        const created = this.store.createDataset(target, body);
        return this.#sendJson(req, res, 201, created);
      }
      if (method === 'PUT') {
        const content = await readBody(req);
        const result = this.store.writeDatasetContent(target, content);
        return this.#sendJson(req, res, 200, result);
      }
      if (method === 'GET') {
        const content = this.store.readDatasetContent(target);
        return this.#sendText(req, res, 200, content);
      }
      if (method === 'DELETE') {
        const deleted = this.store.deleteDatasetOrMember(target);
        return this.#sendJson(req, res, 200, deleted);
      }
    }

    // 5. z/OSMF JES2 Jobs API
    if (pathname === '/zosmf/restjobs/jobs') {
      if (method === 'POST') {
        const rawBody = await readBody(req);
        const contentType = String(req.headers['content-type'] ?? '');
        let job;
        if (contentType.includes('application/json')) {
          const parsed = parseJsonBody(rawBody);
          job = this.store.submitJob({ datasetRef: parsed.file, owner: parsed.owner });
        } else {
          job = this.store.submitJob({ jclText: rawBody });
        }
        return this.#sendJson(req, res, 201, job);
      }
      if (method === 'GET') {
        const owner = parsedUrl.searchParams.get('owner') ?? undefined;
        const prefix = parsedUrl.searchParams.get('prefix') ?? undefined;
        const jobs = this.store.listJobs({ owner, prefix });
        return this.#sendJson(req, res, 200, jobs);
      }
    }

    const jobMatch = /^\/zosmf\/restjobs\/jobs\/([^/]+)\/([^/]+)$/.exec(pathname);
    if (jobMatch && method === 'GET') {
      const jobname = safeDecodeURIComponent(jobMatch[1]);
      const jobid = safeDecodeURIComponent(jobMatch[2]);
      return this.#sendJson(req, res, 200, this.store.getJob(jobid, jobname));
    }

    const spoolListMatch = /^\/zosmf\/restjobs\/jobs\/([^/]+)\/([^/]+)\/files$/.exec(pathname);
    if (spoolListMatch && method === 'GET') {
      const jobname = safeDecodeURIComponent(spoolListMatch[1]);
      const jobid = safeDecodeURIComponent(spoolListMatch[2]);
      return this.#sendJson(req, res, 200, this.store.getJobSpoolFiles(jobid, jobname));
    }

    const spoolRecordsMatch = /^\/zosmf\/restjobs\/jobs\/([^/]+)\/([^/]+)\/files\/(\d+)\/records$/.exec(pathname);
    if (spoolRecordsMatch && method === 'GET') {
      const jobname = safeDecodeURIComponent(spoolRecordsMatch[1]);
      const jobid = safeDecodeURIComponent(spoolRecordsMatch[2]);
      const spoolId = spoolRecordsMatch[3];
      return this.#sendText(req, res, 200, this.store.getJobSpoolRecords(jobid, spoolId, jobname));
    }

    return this.#sendJson(req, res, 404, { message: `Endpoint not found: ${method} ${pathname}` });
  }

  #sendJson(req, res, statusCode, payload) {
    this.#recordLog(req.method ?? 'GET', req.url ?? '/', statusCode);
    res.writeHead(statusCode, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(payload));
  }

  #sendText(req, res, statusCode, text) {
    this.#recordLog(req.method ?? 'GET', req.url ?? '/', statusCode);
    res.writeHead(statusCode, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(text);
  }

  #recordLog(method, url, statusCode) {
    const entry = {
      timestamp: new Date().toISOString().slice(11, 23),
      method,
      url,
      statusCode
    };
    this.requestHistory.push(entry);
    if (this.onRequestLog) {
      this.onRequestLog(entry);
    }
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function safeDecodeURIComponent(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw new StoreError(400, `Malformed URL encoding: ${segment}`);
  }
}

function parseJsonBody(raw) {
  if (!raw.trim()) {
    return {};
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new StoreError(400, 'JSON request body must be an object');
    }
    return parsed;
  } catch (err) {
    if (err instanceof StoreError) throw err;
    throw new StoreError(400, `Invalid JSON request body: ${err.message}`);
  }
}

function extractUsername(authHeader, rawBody) {
  if (authHeader && authHeader.startsWith('Basic ')) {
    const decoded = Buffer.from(authHeader.slice(6), 'base64').toString('utf8');
    const [user] = decoded.split(':');
    return user && user.trim() ? user.trim() : null;
  }
  if (rawBody.trim()) {
    try {
      const parsed = JSON.parse(rawBody);
      const user = parsed?.username ?? parsed?.user ?? null;
      return typeof user === 'string' && user.trim() ? user.trim() : null;
    } catch {
      return null;
    }
  }
  return null;
}

function extractToken(headers) {
  const auth = headers.authorization;
  if (auth && auth.startsWith('Bearer ')) {
    return auth.slice(7).trim();
  }
  const cookie = headers.cookie;
  if (cookie) {
    const match = /apimlAuthenticationToken=([^;]+)/.exec(cookie);
    if (match) {
      return match[1].trim();
    }
  }
  return null;
}

function buildMockJwt(username) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      sub: username.toUpperCase(),
      iss: 'zowe-apiml-sim',
      iat: Math.floor(Date.now() / 1000)
    })
  ).toString('base64url');
  const sig = crypto.randomBytes(16).toString('base64url');
  return `${header}.${payload}.${sig}`;
}
