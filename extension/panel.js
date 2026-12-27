import { connect } from './client.js';
import { compare, explain } from './engine/engine.js';
import { quote } from './engine/soql.js';
import { contains } from './search.js';

const LAYERS = { user: 'User', object: 'Object permission', record: 'Record sharing', field: 'Field-level security' };
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

let client;
/** Why there is no connection, when connecting failed */
let problem;
let page = {};

const get = async (host, path) => {
  const { data, error } = await chrome.runtime.sendMessage({ host, path });
  if (error) throw new Error(error);
  return data;
};

const showError = (error) => $('result').replaceChildren(el('p', { className: 'error', textContent: error.message }));

const findUsers = async (text) => {
  if (!client) throw new Error(problem ?? 'Still connecting to Salesforce. Try again in a moment.');
  return client.query(
    `SELECT Id, Name, Username, IsActive FROM User WHERE (Name LIKE ${contains(text)} OR Username LIKE ${contains(text)}) AND UserType != 'AutomatedProcess' ORDER BY IsActive DESC, Name LIMIT 8`
  );
};

/** A text box that searches users and remembers the one that was picked. */
const userPicker = (input, list) => {
  let picked;
  let timer;
  let search = 0;
  let selected = -1;
  const hide = () => {
    list.hidden = true;
    selected = -1;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  };
  const pick = (user) => {
    picked = user;
    input.value = user.Name;
    hide();
  };
  const mark = (index) => {
    const items = [...list.children];
    if (items.length === 0) return;
    selected = (index + items.length) % items.length;
    items.forEach((item, i) => item.setAttribute('aria-selected', String(i === selected)));
    items[selected].scrollIntoView({ block: 'nearest' });
    input.setAttribute('aria-activedescendant', items[selected].id);
  };
  const show = (users) => {
    list.replaceChildren(
      ...users.map((user, i) => {
        const item = el('li', { id: `${list.id}-${i}` }, user.Name, el('small', { textContent: user.IsActive ? user.Username : `${user.Username} (inactive)` }));
        item.setAttribute('role', 'option');
        item.addEventListener('mousedown', (event) => {
          event.preventDefault();
          pick(user);
        });
        item.pick = () => pick(user);
        return item;
      })
    );
    list.hidden = users.length === 0;
    input.setAttribute('aria-expanded', String(!list.hidden));
    selected = -1;
  };
  input.addEventListener('input', () => {
    picked = undefined;
    clearTimeout(timer);
    const text = input.value.trim();
    const current = ++search;
    if (text.length < 2) return hide();
    timer = setTimeout(async () => {
      try {
        const users = await findUsers(text);
        // Ignore answers to an older search
        if (current === search && document.activeElement === input) show(users);
      } catch (error) {
        showError(error);
      }
    }, 250);
  });
  input.addEventListener('keydown', (event) => {
    if (list.hidden) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      mark(event.key === 'ArrowDown' ? selected + 1 : selected < 0 ? -1 : selected - 1);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      list.children[Math.max(selected, 0)].pick();
    } else if (event.key === 'Escape') hide();
  });
  input.addEventListener('blur', hide);
  return {
    async value() {
      const text = input.value.trim();
      if (!text) return undefined;
      if (picked) return picked.Id;
      const users = await findUsers(text);
      const exact = users.filter((user) => user.Username.toLowerCase() === text.toLowerCase());
      const [match] = exact.length === 1 ? exact : users.length === 1 ? users : [];
      if (match) {
        pick(match);
        return match.Id;
      }
      throw new Error(users.length === 0 ? `No user found for "${text}".` : `Several users match "${text}". Pick one from the list.`);
    },
  };
};

const list = (items) => el('ul', {}, ...items.map((textContent) => el('li', { textContent })));

const reportView = (report) => {
  const state = (ok) => (ok === null ? 'unknown' : ok ? 'ok' : 'no');
  const verb = report.allowed === null ? `might be able to ${report.action}` : `${report.allowed ? 'can' : "can't"} ${report.action}`;
  const what = report.field ? `${report.field} on this record` : 'this record';
  const section = el(
    'section',
    {},
    el('h2', { className: state(report.allowed), textContent: `${report.user.name} ${verb} ${what}` }),
    el('p', { className: 'who', textContent: `Profile: ${report.user.profile ?? 'none'} · Role: ${report.user.role ?? 'none'}` }),
    el(
      'ul',
      { className: 'layers' },
      ...report.layers.map((layer) =>
        el(
          'li',
          { className: state(layer.ok) },
          el('span', { className: 'mark', textContent: layer.ok === null ? '?' : layer.ok ? '✓' : '✗' }),
          el(
            'div',
            {},
            el('b', { textContent: `${LAYERS[layer.name]}: ${layer.ok === null ? 'unclear' : layer.ok ? 'OK' : 'blocked'}` }),
            ...[layer.blocker, ...layer.grantedBy].filter(Boolean).map((textContent) => el('p', { textContent }))
          )
        )
      )
    )
  );
  const fixes = report.layers.flatMap((layer) => layer.suggestions);
  if (fixes.length > 0) section.append(el('h3', { textContent: 'Ways to fix it' }), list(fixes));
  if (report.notes.length > 0) section.append(el('h3', { textContent: 'Notes' }), list(report.notes));
  return section;
};

const comparisonView = ({ user, comparedTo, differences }) => {
  const title = `What ${comparedTo.user.name} has and ${user.user.name} doesn't`;
  const items = differences.flatMap(({ layer, grantedBy }) => (grantedBy.length > 0 ? grantedBy : ['source not found']).map((source) => `${LAYERS[layer]}: ${source}`));
  const none = user.allowed === comparedTo.allowed ? 'No difference: both get the same result.' : 'Nothing is missing.';
  return el('section', {}, el('h3', { textContent: title }), items.length > 0 ? list(items) : el('p', { textContent: none }));
};

const loadPage = async () => {
  const params = new URLSearchParams(location.hash.slice(1));
  page = { host: params.get('host') ?? '', record: params.get('record') ?? '' };
  const current = page;
  $('result').replaceChildren();
  $('field').value = '';
  $('fields').replaceChildren();
  $('record').textContent = 'Loading the record…';
  client = undefined;
  problem = undefined;
  try {
    client = await connect((path) => get(current.host, path));
    const object = (await client.describeGlobal()).find((o) => o.keyPrefix === page.record.slice(0, 3));
    if (!object) throw new Error("This type of record isn't available through the API.");
    const describe = await client.describe(object.name);
    const nameField = describe.fields.find((f) => f.nameField)?.name;
    const [row] = nameField ? await client.query(`SELECT ${nameField} FROM ${object.name} WHERE Id = ${quote(page.record)}`) : [];
    if (current !== page) return;
    $('record').textContent = `${describe.label}: ${row?.[nameField] ?? page.record}`;
    $('fields').replaceChildren(...describe.fields.map((f) => el('option', { value: f.name, label: f.label })));
  } catch (error) {
    if (current !== page) return;
    problem = error.message;
    $('record').textContent = page.record;
    showError(error);
  }
};

const user = userPicker($('user'), $('user-list'));
const other = userPicker($('other'), $('other-list'));

$('form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const submit = event.target.querySelector('[type=submit]');
  const current = page;
  submit.disabled = true;
  submit.textContent = 'Checking…';
  $('result').replaceChildren();
  try {
    const request = {
      user: await user.value(),
      record: page.record,
      action: new FormData(event.target).get('action'),
      field: $('field').value.trim() || undefined,
    };
    const compareTo = await other.value();
    const views = compareTo
      ? await compare(client, { ...request, compareTo }).then((c) => [comparisonView(c), reportView(c.user), reportView(c.comparedTo)])
      : [reportView(await explain(client, request))];
    // The user may have moved to another record while waiting
    if (current === page) $('result').replaceChildren(...views);
  } catch (error) {
    if (current === page) showError(error);
  } finally {
    submit.disabled = false;
    submit.textContent = 'Explain';
  }
});

addEventListener('hashchange', loadPage);
await loadPage();
