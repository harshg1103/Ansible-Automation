import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseYaml } from '../src/ansible/yaml-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

test('parses main Ansible playbook structure accurately', () => {
  const raw = fs.readFileSync(path.join(rootDir, 'playbooks', '01_provision_and_deploy.yml'), 'utf8');
  const parsed = parseYaml(raw);

  assert.equal(Array.isArray(parsed), true);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].hosts, 'zos_lpar1');
  assert.equal(parsed[0].gather_facts, false);
  assert.equal(parsed[0].vars.hlq, 'ZOSMF.DEMO');
  assert.equal(parsed[0].tasks.length, 9);
  assert.equal(parsed[0].tasks[1]['ibm.ibm_zos_core.zos_data_set'].record_length, 80);
  assert.equal(parsed[0].tasks[7]['ansible.builtin.assert'].that[0], 'job_output.ret_code == "CC 0000"');
});

test('parses inventory hosts YAML and ignores comments', () => {
  const raw = `
# Inventory comment
all:
  children:
    zos_mainframes:
      hosts:
        zos_lpar1:
          ansible_host: 127.0.0.1 # inline comment
          zowe_apiml_port: 7554
          ssl_verify: false
`;
  const parsed = parseYaml(raw);
  const host = parsed.all.children.zos_mainframes.hosts.zos_lpar1;
  assert.equal(host.ansible_host, '127.0.0.1');
  assert.equal(host.zowe_apiml_port, 7554);
  assert.equal(host.ssl_verify, false);
});
