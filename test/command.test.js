import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, it } from 'node:test';
import { ID, id, makeOrg, serve, share, verdict } from './fake-org.js';

const org = makeOrg();
org.tables.UserRecordAccess.push(verdict(ID.priya, ID.account, 0), verdict(ID.rahul, ID.account, 3));
// More rows than one page of the fake server
org.tables.AccountShare.push(...[ID.inner, ID.repRole, ID.territory, ID.team].map((group) => share(group, 'Rule', 'Read')));

let fake;
let home;
before(async () => {
  fake = await serve(org);
  home = mkdtempSync(join(tmpdir(), 'why-access-'));
});
after(() => {
  fake.server.close();
  rmSync(home, { recursive: true, force: true });
});

const sf = (...args) =>
  new Promise((resolve) => {
    const env = { ...process.env, HOME: home, USERPROFILE: home, SF_ORG_INSTANCE_URL: fake.url, SF_ORG_API_VERSION: '66.0', SF_DISABLE_TELEMETRY: 'true', NO_COLOR: '1' };
    const token = `${id('00D', 1).slice(0, 15)}!${'x'.repeat(80)}`;
    execFile(process.execPath, ['bin/run.js', 'why', 'access', '-o', token, ...args], { env }, (error, stdout, stderr) =>
      resolve({ code: error?.code ?? 0, stdout, stderr })
    );
  });

it('explains and compares over the REST API, using only GET requests', async () => {
  const { code, stdout, stderr } = await sf('-u', 'priya@example.com', '-r', ID.account, '--compare-to', 'rahul@example.com');
  assert.equal(code, 0, stderr);
  assert.match(stdout, /Priya can't read Account "Acme"/);
  assert.match(stdout, /public group "Key Accounts"/, 'reads every page');
  assert.match(stdout, /What Rahul has and Priya doesn't:\s+Record sharing\s+- The user owns the record/);
  assert.deepEqual([...fake.methods], ['GET']);
  if (process.env.SHOW) console.log(stdout);
});

it('returns the report with --json', async () => {
  const { stdout, stderr } = await sf('-u', ID.rahul, '-r', ID.account, '--json');
  const { status, result } = JSON.parse(stdout || stderr);
  assert.equal(status, 0);
  assert.equal(result.allowed, true);
});

it('fails with a clear message', async () => {
  const { code, stderr } = await sf('-u', 'nobody@example.com', '-r', ID.account);
  assert.notEqual(code, 0);
  assert.match(stderr, /No user found/);
});
