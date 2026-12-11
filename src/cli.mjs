import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { MainframeStore } from './server/mainframe-store.mjs';
import { MockZoweServer } from './server/mock-zowe-server.mjs';
import { PlaybookRunner } from './ansible/playbook-runner.mjs';
import { runZoweCommand } from './cli/zowe-commands.mjs';
import {
  c,
  renderArchitectureDiagram,
  renderHttpTrace,
  renderMainframeSnapshot,
  renderPlayBanner,
  renderPlayRecap,
  renderTaskHeader,
  renderTaskResult
} from './cli/display.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(__dirname, '..');

/**
 * Main CLI entrypoint supporting demo, playbook, zowe, server, reset, and interactive menu modes.
 * @param {string[]} argv
 */
export async function runCli(argv, options = {}) {
  const baseDir = options.baseDir ?? PROJECT_ROOT;
  const stateFilePath = options.stateFilePath ?? path.join(baseDir, 'state', 'dasd_state.json');
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;

  const [command, ...rest] = argv;
  if (!command) {
    if (process.stdin.isTTY && !options.nonInteractive) {
      return runInteractiveMenu({ baseDir, stateFilePath, stdout, stderr });
    }
    stdout.write(`${getUsageText()}\n`);
    return 0;
  }

  if (command === '--help' || command === '-h' || command === 'help') {
    stdout.write(`${getUsageText()}\n`);
    return 0;
  }

  if (command === 'reset') {
    const store = new MainframeStore({ stateFilePath, skipLoad: true });
    store.reset();
    stdout.write(`${c.green}Mainframe state reset (${stateFilePath} cleared).${c.reset}\n`);
    return 0;
  }

  if (command === 'server') {
    const rawPort = rest[0] ?? '7554';
    const port = Number(rawPort);
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      stderr.write(`${c.red}Invalid port "${rawPort}". Expected an integer between 0 and 65535.${c.reset}\n`);
      return 1;
    }
    const store = new MainframeStore({ stateFilePath });
    const server = new MockZoweServer(store, {
      port,
      onRequestLog: (entry) => stdout.write(`${renderHttpTrace(entry)}\n`)
    });
    const info = await server.start();
    stdout.write(renderArchitectureDiagram(info.port));
    stdout.write(`${c.green}Mock Zowe API ML + z/OSMF server listening on ${info.url}${c.reset}\n`);
    stdout.write(`${c.dim}Press Ctrl+C to stop.${c.reset}\n`);
    await new Promise((resolve) => {
      const shutdown = async () => {
        await server.stop();
        resolve();
      };
      process.once('SIGINT', shutdown);
      process.once('SIGTERM', shutdown);
    });
    return 0;
  }

  if (command === 'demo') {
    const auto = rest.includes('--auto') || rest.includes('--fast') || !process.stdin.isTTY;
    return runVivaPresentation({ baseDir, stateFilePath, stdout, stderr, auto });
  }

  if (command === 'playbook') {
    const traceHttp = !rest.includes('--quiet-http');
    const positional = rest.filter((arg) => !arg.startsWith('--'));
    const playbookFile = positional[0] ?? 'playbooks/01_provision_and_deploy.yml';
    return executePlaybookWithMockServer({
      baseDir,
      stateFilePath,
      playbookFile,
      stdout,
      stderr,
      traceHttp,
      stepPause: false
    });
  }

  if (command === 'zowe') {
    const store = new MainframeStore({ stateFilePath });
    const server = new MockZoweServer(store, { port: 0 });
    const info = await server.start();
    try {
      const res = await runZoweCommand(rest, { baseUrl: info.url, baseDir, store });
      stdout.write(`${res.output}\n`);
      return res.exitCode;
    } catch (err) {
      stderr.write(`${c.red}Zowe CLI Error: ${err.message}${c.reset}\n`);
      return 1;
    } finally {
      await server.stop();
    }
  }

  stderr.write(`${c.red}Unknown command "${command}".${c.reset}\n\n${getUsageText()}\n`);
  return 1;
}

async function runInteractiveMenu({ baseDir, stateFilePath, stdout, stderr }) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    while (true) {
      stdout.write(`\n${renderArchitectureDiagram(7554)}`);
      stdout.write([
        `${c.bold}Select a Demonstration Mode:${c.reset}`,
        `  ${c.cyan}1.${c.reset} Guided Viva Presentation (Step-by-step with pauses & narration)`,
        `  ${c.cyan}2.${c.reset} Auto-Run End-to-End Playbook (01_provision_and_deploy.yml)`,
        `  ${c.cyan}3.${c.reset} Idempotency Demo (Re-run playbook -> shows changed=0, ok=9)`,
        `  ${c.cyan}4.${c.reset} JCL Error & Spool Diagnostics Demo (02_jcl_error_demo.yml)`,
        `  ${c.cyan}5.${c.reset} Inspect Simulated Mainframe State (DASD Datasets & JES2 Jobs)`,
        `  ${c.cyan}6.${c.reset} Reset Simulated Mainframe State`,
        `  ${c.cyan}0.${c.reset} Exit`,
        ''
      ].join('\n'));

      const choice = (await rl.question(`${c.bold}Enter choice [1-6, 0]: ${c.reset}`)).trim();
      if (choice === '0' || choice.toLowerCase() === 'q') {
        break;
      }
      if (choice === '1') {
        await runVivaPresentation({ baseDir, stateFilePath, stdout, stderr, auto: false, rl });
      } else if (choice === '2') {
        await executePlaybookWithMockServer({
          baseDir,
          stateFilePath,
          playbookFile: 'playbooks/01_provision_and_deploy.yml',
          stdout,
          stderr,
          traceHttp: true,
          stepPause: false
        });
      } else if (choice === '3') {
        stdout.write(`\n${c.yellow}Running playbook against existing state to demonstrate Ansible idempotency...${c.reset}\n`);
        await executePlaybookWithMockServer({
          baseDir,
          stateFilePath,
          playbookFile: 'playbooks/01_provision_and_deploy.yml',
          stdout,
          stderr,
          traceHttp: true,
          stepPause: false
        });
      } else if (choice === '4') {
        await executePlaybookWithMockServer({
          baseDir,
          stateFilePath,
          playbookFile: 'playbooks/02_jcl_error_demo.yml',
          stdout,
          stderr,
          traceHttp: true,
          stepPause: false
        });
      } else if (choice === '5') {
        const store = new MainframeStore({ stateFilePath });
        stdout.write(`${renderMainframeSnapshot(store)}\n`);
      } else if (choice === '6') {
        const store = new MainframeStore({ stateFilePath });
        store.reset();
        stdout.write(`${c.green}Simulated mainframe state reset cleanly.${c.reset}\n`);
      } else {
        stdout.write(`${c.red}Invalid selection.${c.reset}\n`);
      }
    }
    return 0;
  } finally {
    rl.close();
  }
}

async function runVivaPresentation({ baseDir, stateFilePath, stdout, stderr, auto, rl: externalRl = null }) {
  const store = new MainframeStore({ stateFilePath, skipLoad: true });
  store.reset();

  const rl = externalRl ?? (!auto && process.stdin.isTTY
    ? readline.createInterface({ input: process.stdin, output: process.stdout })
    : null);

  try {
    stdout.write(`\n${c.bold}${c.magenta}Starting fresh Viva Presentation Demo (clean DASD/JES2 state)...${c.reset}\n`);
    const exitCode = await executePlaybookWithMockServer({
      baseDir,
      stateFilePath,
      playbookFile: 'playbooks/01_provision_and_deploy.yml',
      stdout,
      stderr,
      traceHttp: true,
      stepPause: !auto,
      rl
    });

    if (exitCode === 0) {
      const updatedStore = new MainframeStore({ stateFilePath });
      stdout.write(`${renderMainframeSnapshot(updatedStore)}\n`);
    }
    return exitCode;
  } finally {
    if (!externalRl && rl) {
      rl.close();
    }
  }
}

async function executePlaybookWithMockServer({
  baseDir,
  stateFilePath,
  playbookFile,
  stdout,
  stderr,
  traceHttp,
  stepPause,
  rl = null
}) {
  const store = new MainframeStore({ stateFilePath });
  const server = new MockZoweServer(store, {
    port: 0,
    onRequestLog: traceHttp ? (entry) => stdout.write(`${renderHttpTrace(entry)}\n`) : null
  });
  const info = await server.start();

  try {
    stdout.write(renderArchitectureDiagram(info.port));
    const runner = new PlaybookRunner({
      baseDir,
      defaultEndpoint: info.url,
      onEvent: async (evt) => {
        if (evt.type === 'play_start') {
          stdout.write(`${renderPlayBanner(evt.name, evt.host)}\n`);
        } else if (evt.type === 'task_start') {
          if (stepPause && rl) {
            await rl.question(`\n${c.dim}[Press Enter to execute Task ${evt.index}/${evt.total}: ${evt.name}]${c.reset}`);
          }
          stdout.write(`${renderTaskHeader(evt)}\n`);
        } else if (evt.type === 'task_end') {
          stdout.write(`${renderTaskResult(evt)}\n`);
        } else if (evt.type === 'play_recap') {
          stdout.write(`${renderPlayRecap(evt.host, evt.stats)}\n`);
        }
      }
    });

    const summary = await runner.runFile(playbookFile);
    return summary.stats.failed > 0 ? 1 : 0;
  } catch (err) {
    stderr.write(`${c.red}Playbook execution failed: ${err.message}${c.reset}\n`);
    return 1;
  } finally {
    await server.stop();
  }
}

export function getUsageText() {
  return [
    `${c.bold}Zowe + Ansible Automation Simulator${c.reset}`,
    '',
    'Usage:',
    '  node bin/sim.mjs                  Launch interactive presentation menu',
    '  node bin/sim.mjs demo [--auto]    Run guided viva presentation (--auto skips pauses)',
    '  node bin/sim.mjs playbook <file>  Execute an Ansible YAML playbook against mock Zowe',
    '  node bin/sim.mjs zowe <args...>   Run simulated Zowe CLI commands (files/jobs/state)',
    '  node bin/sim.mjs server [port]    Start standalone mock Zowe API ML + z/OSMF server',
    '  node bin/sim.mjs reset            Clear persisted simulated DASD & JES2 state'
  ].join('\n');
}
