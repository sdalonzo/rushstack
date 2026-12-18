// Runs on a Linux CI runner. Reproduces the DaemonProcessStat flake and shows the fix removes it.
// For each arm, spawns a detached child through a symlink named "a) b (c" and counts how often /proc already
// shows it as a zombie (state Z) right after 'spawn', and how often the fixed wait sees it named and alive.
'use strict';
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const RUNS = 200;
const NAME = 'a) b (c';

function statText(pid) {
  try {
    return fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
  } catch {
    return '';
  }
}
function state(text) {
  return text.slice(text.lastIndexOf(')')).split(' ')[1];
}
async function waitNamed(pid) {
  for (let i = 0; i < 250; i++) {
    if (statText(pid).includes(`(${NAME}) `)) return true;
    await new Promise((r) => setTimeout(r, 20));
  }
  return false;
}

async function arm(label, target, args, waitForName) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'stat-race-'));
  const exe = path.join(folder, NAME);
  fs.symlinkSync(target, exe);
  const tally = {};
  for (let i = 0; i < RUNS; i++) {
    const child = spawn(exe, args, { detached: true, stdio: 'ignore' });
    await once(child, 'spawn');
    const named = waitForName ? await waitNamed(child.pid) : undefined;
    const s = state(statText(child.pid)) ?? 'gone';
    const key = waitForName ? `named=${named} state=${s}` : `state=${s}`;
    tally[key] = (tally[key] ?? 0) + 1;
    child.kill('SIGKILL');
    await once(child, 'exit');
  }
  fs.rmSync(folder, { recursive: true, force: true });
  console.log(`${label}: ${JSON.stringify(tally)}`);
}

(async () => {
  console.log(execFileSync('sh', ['-c', 'grep PRETTY_NAME /etc/os-release; ls -l /bin/sleep /usr/bin/sleep; readlink -f /bin/sleep; sleep --version | head -1; dpkg -S "$(readlink -f /bin/sleep)" 2>&1 | head -1'], { encoding: 'utf8' }));
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'stat-name-'));
  const exe = path.join(folder, NAME);
  fs.symlinkSync('/bin/sleep', exe);
  try {
    execFileSync(exe, ['1'], { stdio: 'pipe' });
    console.log('renamed sleep: ran for 1 s, exit 0');
  } catch (e) {
    console.log(`renamed sleep: exit ${e.status}, stderr ${JSON.stringify(String(e.stderr).trim())}`);
  }
  fs.rmSync(folder, { recursive: true, force: true });
  await arm('old test (sleep, read right after spawn)', '/bin/sleep', ['30'], false);
  await arm('new test (node, wait for the name)', process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], true);
})();
