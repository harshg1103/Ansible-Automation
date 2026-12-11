# Ansible Automation in Zowe — Local CLI Simulator

A zero-dependency Node.js CLI simulator designed for **college presentations and viva demos** to demonstrate how **Ansible** automates **IBM z/OS mainframe workflows** through **Zowe** (Zowe CLI, Zowe API Mediation Layer, and z/OSMF REST APIs) without needing live mainframe access.

## Architecture Demonstrated

```text
[1] Ansible Control Node (playbooks/*.yml + inventory/hosts.yml)
        │  Runs idempotent tasks (ibm.ibm_zos_core + Zowe modules)
        ▼
[2] Zowe CLI / REST Client (zowe.config.json Team Profile)
        │  Sends REST calls with API ML JWT (apimlAuthenticationToken)
        ▼
[3] Mock Zowe API Mediation Layer (127.0.0.1:7554)
        │  Authenticates & routes /zosmf/restfiles and /zosmf/restjobs
        ▼
[4] Simulated z/OSMF + z/OS Mainframe (SYS1 / JES2)
        ├── DASD Storage : Partitioned Datasets (COBOL, JCL, LOAD)
        └── JES2 Spool   : Job Queue, JESMSGLG, JESJCL, SYSOUT
```

## Quick Start

From `d:\College\zowe-ansible-sim`:

- **Interactive Presentation Menu** (recommended for viva):
  ```powershell
  .\start-demo.cmd
  ```
  *(or `node bin/sim.mjs`)*

- **Guided Step-by-Step Viva Demo** (pauses at each Ansible task):
  ```powershell
  node bin/sim.mjs demo
  ```

- **Auto-Run End-to-End Demo** (no pauses):
  ```powershell
  node bin/sim.mjs demo --auto
  ```

- **Idempotency Demo** (run `01_provision_and_deploy.yml` a second time):
  ```powershell
  node bin/sim.mjs playbook playbooks/01_provision_and_deploy.yml
  ```

- **JCL Error & Spool Diagnostics Demo**:
  ```powershell
  node bin/sim.mjs playbook playbooks/02_jcl_error_demo.yml
  ```

- **Mock Zowe CLI Inspection Commands**:
  ```powershell
  node bin/sim.mjs zowe files list ds "ZOSMF.DEMO.*"
  node bin/sim.mjs zowe files view ds "ZOSMF.DEMO.COBOL(PAYROLL)"
  node bin/sim.mjs zowe jobs list jobs
  node bin/sim.mjs zowe state
  node bin/sim.mjs reset
  ```

## Running Tests

```powershell
node --test tests/*.test.mjs
```
