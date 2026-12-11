/**
 * HTTP REST client communicating with the Zowe API Mediation Layer + z/OSMF endpoints.
 */
export class ZoweClient {
  /**
   * @param {string} baseUrl
   */
  constructor(baseUrl) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.token = null;
    this.username = null;
  }

  async getGatewayStatus() {
    return this.#requestJson('GET', '/api/v1/gateway/status');
  }

  async login(username = 'ZOSUSER') {
    const res = await this.#requestJson('POST', '/api/v1/gateway/auth/login', {
      username
    });
    this.token = res.token;
    this.username = res.username;
    return res;
  }

  async listDatasets(dslevel = '*') {
    const query = encodeURIComponent(dslevel);
    return this.#requestJson('GET', `/zosmf/restfiles/ds?dslevel=${query}`);
  }

  async listMembers(dsname) {
    return this.#requestJson('GET', `/zosmf/restfiles/ds/${encodeURIComponent(dsname)}/member`);
  }

  async createDataset(name, spec) {
    return this.#requestJson('POST', `/zosmf/restfiles/ds/${encodeURIComponent(name)}`, spec);
  }

  async uploadDatasetContent(target, content) {
    return this.#requestJson('PUT', `/zosmf/restfiles/ds/${encodeURIComponent(target)}`, content, 'text/plain');
  }

  async readDatasetContent(target) {
    return this.#requestText('GET', `/zosmf/restfiles/ds/${encodeURIComponent(target)}`);
  }

  async deleteDatasetOrMember(target) {
    return this.#requestJson('DELETE', `/zosmf/restfiles/ds/${encodeURIComponent(target)}`);
  }

  async submitJobFromDataset(datasetRef) {
    return this.#requestJson('POST', '/zosmf/restjobs/jobs', {
      file: `//'${datasetRef}'`,
      owner: this.username ?? 'ZOSUSER'
    });
  }

  async listJobs(owner = '*') {
    return this.#requestJson('GET', `/zosmf/restjobs/jobs?owner=${encodeURIComponent(owner)}`);
  }

  async getJobStatus(jobname, jobid) {
    return this.#requestJson('GET', `/zosmf/restjobs/jobs/${encodeURIComponent(jobname)}/${encodeURIComponent(jobid)}`);
  }

  async getJobSpoolFiles(jobname, jobid) {
    return this.#requestJson('GET', `/zosmf/restjobs/jobs/${encodeURIComponent(jobname)}/${encodeURIComponent(jobid)}/files`);
  }

  async getJobSpoolRecords(jobname, jobid, spoolId) {
    return this.#requestText(
      'GET',
      `/zosmf/restjobs/jobs/${encodeURIComponent(jobname)}/${encodeURIComponent(jobid)}/files/${spoolId}/records`
    );
  }

  #buildHeaders(contentType) {
    const headers = {};
    if (this.token) {
      headers.Authorization = `Bearer ${this.token}`;
    }
    if (contentType) {
      headers['Content-Type'] = contentType;
    }
    return headers;
  }

  async #requestJson(method, path, body = undefined, contentType = 'application/json') {
    const payload = body === undefined
      ? undefined
      : (typeof body === 'string' ? body : JSON.stringify(body));

    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: this.#buildHeaders(payload !== undefined ? contentType : null),
      body: payload
    });
    const text = await res.text();
    let data = {};
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = { message: text };
      }
    }
    if (!res.ok) {
      const err = new Error(data.message ?? `HTTP ${res.status} on ${method} ${path}`);
      err.statusCode = res.status;
      err.body = data;
      throw err;
    }
    return data;
  }

  async #requestText(method, path) {
    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: this.#buildHeaders(null)
    });
    const text = await res.text();
    if (!res.ok) {
      let msg = text;
      try {
        msg = JSON.parse(text).message ?? text;
      } catch {
        // Keep raw error text
      }
      const err = new Error(msg || `HTTP ${res.status} on ${method} ${path}`);
      err.statusCode = res.status;
      throw err;
    }
    return text;
  }
}
