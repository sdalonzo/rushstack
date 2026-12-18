// TEMPORARY, fork only. Compares three ways of starting a child named "a) b (c" and reading /proc/<pid>/stat:
//   old: /bin/sleep through a link of that name, read right after 'spawn' (the test on main)
//   v1:  Node.js through a link of that name, wait for the name (first fix)
//   v2:  Node.js that sets process.title to that name, wait for the name (current fix)
// Each arm runs with the read right after 'spawn' and 50 ms later, as a busy Jest worker might.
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
function comm(text) {
  return text ? text.slice(text.indexOf('(') + 1, text.lastIndexOf(')')) : 'gone';
}
function state(text) {
  return text ? text.slice(text.lastIndexOf(')') + 2).split(' ')[0] : 'gone';
}
async function waitNamed(pid) {
  // 1 s here; the test's waitUntilAsync allows 5 s.
  for (let i = 0; i < 50; i++) {
    if (statText(pid).includes(`(${NAME}) `)) return true;
    await new Promise((r) => setTimeout(r, 20));
  }
  return false;
}

async function arm(label, makeChild, waitForName, delayMs) {
  const tally = {};
  for (let i = 0; i < RUNS; i++) {
    const child = makeChild();
    const exited = once(child, 'exit');
    await once(child, 'spawn');
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    const named = waitForName ? await waitNamed(child.pid) : statText(child.pid).includes(`(${NAME}) `);
    const text = statText(child.pid);
    const key = named ? `named state=${state(text)}` : `NOT named, comm=${JSON.stringify(comm(text))} state=${state(text)}`;
    tally[key] = (tally[key] ?? 0) + 1;
    child.kill('SIGKILL');
    await exited;
  }
  console.log(`${label}: ${JSON.stringify(tally)}`);
}

(async () => {
  console.log(
    execFileSync('sh', ['-c', 'grep PRETTY_NAME /etc/os-release; readlink -f /bin/sleep; sleep --version | head -1'], {
      encoding: 'utf8'
    }) + `node ${process.version}`
  );
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'stat-race-'));
  const sleepLink = path.join(folder, 'sleep', NAME);
  const nodeLink = path.join(folder, 'node', NAME);
  fs.mkdirSync(path.dirname(sleepLink));
  fs.mkdirSync(path.dirname(nodeLink));
  fs.symlinkSync('/bin/sleep', sleepLink);
  fs.symlinkSync(process.execPath, nodeLink);
  const options = { detached: true, stdio: 'ignore' };
  const arms = {
    old: [() => spawn(sleepLink, ['30'], options), false],
    v1: [() => spawn(nodeLink, ['-e', 'setTimeout(() => {}, 30000)'], options), true],
    v2: [
      () =>
        spawn(
          process.execPath,
          ['-e', `process.title = ${JSON.stringify(NAME)}; setTimeout(() => {}, 30000);`],
          options
        ),
      true
    ]
  };
  for (const delayMs of [0, 50]) {
    for (const [name, [makeChild, wait]] of Object.entries(arms)) {
      await arm(`${name}, read ${delayMs} ms after spawn`, makeChild, wait, delayMs);
    }
  }
  fs.rmSync(folder, { recursive: true, force: true });
})();
