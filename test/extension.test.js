import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { connect } from '../extension/client.js';
import { contains } from '../extension/search.js';
import { apiHost, get } from '../extension/session.js';

const HOST = 'acme--dev.sandbox.lightning.force.com';
const answer = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
const browser = (response, session = { value: 'secret' }) => {
  const calls = [];
  return {
    calls,
    getCookie: async (details) => (calls.push(details), session),
    fetch: async (url, options) => (calls.push({ url, options }), response),
  };
};

it('ships the same engine as the CLI (run "npm run build:extension" if this fails)', () => {
  const text = (path) => readFileSync(path, 'utf8').replace(/\r/g, '');
  for (const file of ['engine.js', 'principals.js', 'soql.js']) assert.equal(text(`extension/engine/${file}`), text(`lib/${file}`), file);
});

it('sends the session only to the My Domain host of a Lightning page', async () => {
  assert.equal(apiHost(HOST), 'acme--dev.sandbox.my.salesforce.com');
  for (const host of ['evil.com', 'evil.com/x.lightning.force.com', 'a@evil.com#.lightning.force.com', 'x.lightning.force.com.evil.com', '']) {
    assert.throws(() => apiHost(host), /not a Salesforce Lightning page/, host);
  }
  const fake = browser(answer([]));
  await get(HOST, '/services/data/', fake);
  assert.equal(fake.calls[0].url, 'https://acme--dev.sandbox.my.salesforce.com');
  assert.equal(fake.calls[1].url, 'https://acme--dev.sandbox.my.salesforce.com/services/data/');
  assert.equal(fake.calls[1].options.method, undefined, 'GET');
  assert.equal(fake.calls[1].options.redirect, 'error');
});

it('refuses paths outside the REST API', async () => {
  const fake = browser(answer([]));
  await assert.rejects(get(HOST, '.evil.com/services/data/', fake), /Only the Salesforce REST API/);
  assert.equal(fake.calls.length, 0);
});

it('explains connection problems', async () => {
  await assert.rejects(get(HOST, '/services/data/', browser(answer([]), null)), /No Salesforce session found/);
  await assert.rejects(get(HOST, '/services/data/', browser(answer([], 401))), /session has expired/);
  await assert.rejects(get(HOST, '/services/data/', browser(answer([{ message: 'Bad query' }], 400))), /Bad query/);
});

it('uses the newest API version and reads every page', async () => {
  const pages = {
    '/services/data/': [{ url: '/services/data/v65.0' }, { url: '/services/data/v66.0' }],
    '/services/data/v66.0/query?q=SELECT%20Id%20FROM%20User': { totalSize: 3, done: false, records: [1, 2], nextRecordsUrl: '/next' },
    '/next': { totalSize: 3, done: true, records: [3] },
    '/services/data/v66.0/query?q=short': { totalSize: 3, done: true, records: [1] },
  };
  const client = await connect(async (path) => pages[path]);
  assert.deepEqual(await client.query('SELECT Id FROM User'), [1, 2, 3]);
  await assert.rejects(client.query('short'), /Only 1 of 3 rows/);
});

it('searches for the exact text, including wildcards and quotes', () => {
  assert.equal(contains('Priya'), "'%Priya%'");
  assert.equal(contains('john_doe 100%'), "'%john\\_doe 100\\%%'");
  assert.equal(contains("O'Brien"), "'%O\\'Brien%'");
});
