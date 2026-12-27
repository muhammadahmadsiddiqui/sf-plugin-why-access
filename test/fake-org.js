// A small in-memory org: evaluates the SOQL the plugin sends, and rejects unknown objects and fields like Salesforce does.
import { createServer } from 'node:http';

export const id = (prefix, n) => `${prefix}000000000${String(n).padStart(3, '0')}AAA`;

const SCHEMA = {
  User: 'Id Name Username IsActive UserType UserRoleId UserRole.Name Profile.Name',
  UserRole: 'Id Name ParentRoleId',
  Group: 'Id Name Type RelatedId DoesIncludeBosses',
  GroupMember: 'GroupId UserOrGroupId Group.Name Group.Type',
  EntityDefinition: 'QualifiedApiName InternalSharingModel ExternalSharingModel',
  UserRecordAccess: 'RecordId UserId HasReadAccess HasEditAccess HasDeleteAccess',
  PermissionSetAssignment:
    'AssigneeId PermissionSetId IsActive PermissionSet.Label PermissionSet.IsOwnedByProfile PermissionSet.Profile.Name PermissionSet.PermissionsViewAllData PermissionSet.PermissionsModifyAllData PermissionSetGroup.MasterLabel',
  ObjectPermissions:
    'ParentId SobjectType PermissionsRead PermissionsEdit PermissionsDelete PermissionsViewAllRecords PermissionsModifyAllRecords PermissionsViewAllFields Parent.Label Parent.IsOwnedByProfile Parent.Type',
  FieldPermissions: 'ParentId SobjectType Field PermissionsRead PermissionsEdit Parent.Label Parent.IsOwnedByProfile Parent.Type',
  RestrictionRule: 'MasterLabel TargetEntity IsActive EnforcementType',
  Account: 'Id Name OwnerId Owner.Name',
  AccountShare: 'AccountId UserOrGroupId RowCause AccountAccessLevel',
  Task__c: 'Id Name Project__c',
};

const get = (row, path) => path.split('.').reduce((value, key) => value?.[key], row) ?? null;

export const run = (tables, soql) => {
  const match = /^SELECT (.+?) FROM (\w+)(?: WHERE (.+))?$/.exec(soql);
  if (!match) throw new Error(`MALFORMED_QUERY: ${soql}`);
  const [, fields, object, where] = match;
  const known = SCHEMA[object]?.split(' ');
  if (!known) throw new Error(`INVALID_TYPE: ${object}`);
  const check = (field) => {
    if (!known.includes(field)) throw new Error(`INVALID_FIELD: ${object}.${field}`);
    return field;
  };
  fields.split(', ').forEach(check);
  const unescape = (text) => text.slice(1, -1).replace(/\\(.)/g, '$1');
  const conditions = (where ? where.split(/ AND (?=[\w.]+ (?:=|!=|IN) )/) : []).map((condition) => {
    const parts = /^([\w.]+) (=|!=|IN) (.+)$/.exec(condition);
    if (!parts) throw new Error(`MALFORMED_QUERY: ${condition}`);
    const [, field, operator, raw] = parts;
    check(field);
    const string = /^'(?:[^'\\]|\\.)*'$/;
    if (operator === 'IN') {
      const values = raw.slice(1, -1).split(',');
      if (!values.every((value) => string.test(value))) throw new Error(`MALFORMED_QUERY: ${condition}`);
      return (row) => values.map(unescape).includes(get(row, field));
    }
    if (raw !== 'true' && raw !== 'false' && !string.test(raw)) throw new Error(`MALFORMED_QUERY: ${condition}`);
    const value = raw === 'true' ? true : raw === 'false' ? false : unescape(raw);
    return (row) => (get(row, field) === value) === (operator === '=');
  });
  return (tables[object] ?? []).filter((row) => conditions.every((test) => test(row)));
};

export const fakeClient = (org) => ({
  query: async (soql) => run(org.tables, soql),
  toolingQuery: async (soql) => run(org.tables, soql),
  describeGlobal: async () => org.objects,
  describe: async (name) => org.describes[name],
});

/** Serves the org over the REST API, two rows per page, so that paging is exercised too. */
export const serve = (org, pageSize = 2) =>
  new Promise((resolve) => {
    const methods = new Set();
    const cursors = new Map();
    const server = createServer((request, response) => {
      methods.add(request.method);
      const url = new URL(request.url, 'http://localhost');
      const send = (status, body) => {
        response.writeHead(status, { 'content-type': 'application/json' });
        response.end(JSON.stringify(body));
      };
      const page = (rows, total, base) => {
        const rest = rows.slice(pageSize);
        const cursor = `01g${cursors.size}`;
        if (rest.length > 0) cursors.set(cursor, { rows: rest, total });
        send(200, {
          totalSize: total, done: rest.length === 0, records: rows.slice(0, pageSize),
          ...(rest.length > 0 ? { nextRecordsUrl: `${base}/${cursor}` } : {}),
        });
      };
      try {
        const query = /^(.*\/query)(?:\/(\w+))?\/?$/.exec(url.pathname);
        if (url.pathname === '/services/data' || url.pathname === '/services/data/') return send(200, [{ version: '66.0' }]);
        if (query?.[2]) return page(cursors.get(query[2]).rows, cursors.get(query[2]).total, query[1]);
        if (query) {
          const rows = run(org.tables, url.searchParams.get('q'));
          return page(rows, rows.length, query[1]);
        }
        const describe = /\/sobjects\/(\w+)\/describe$/.exec(url.pathname);
        if (describe) return send(200, org.describes[describe[1]]);
        if (/\/sobjects\/?$/.test(url.pathname)) return send(200, { sobjects: org.objects });
        if (/userinfo/.test(url.pathname)) return send(200, { preferred_username: 'admin@example.com', organization_id: id('00D', 1), user_id: id('005', 9) });
        return send(404, [{ errorCode: 'NOT_FOUND', message: request.url }]);
      } catch (error) {
        return send(400, [{ errorCode: error.message.split(':')[0], message: error.message }]);
      }
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, methods, url: `http://127.0.0.1:${server.address().port}` }));
  });

export const ID = {
  boss: id('005', 1), priya: id('005', 2), rahul: id('005', 3), gone: id('005', 4),
  ceo: id('00E', 1), rep: id('00E', 2), other: id('00E', 3),
  account: id('001', 1), task: id('a01', 1), project: id('a00', 1),
  team: id('00G', 1), inner: id('00G', 2), everyone: id('00G', 3), repRole: id('00G', 4), queue: id('00G', 5), territory: id('00G', 6),
  profile: id('0PS', 1), extra: id('0PS', 2), group: id('0PS', 3),
};

export const makeOrg = () => {
  const user = (userId, name, role, IsActive = true) => ({
    Id: userId, Name: name, Username: `${name.toLowerCase()}@example.com`, IsActive, UserType: 'Standard',
    UserRoleId: role?.[0] ?? null, UserRole: role ? { Name: role[1] } : null, Profile: { Name: 'Sales' },
  });
  const profileAssignment = (AssigneeId) => ({
    AssigneeId, PermissionSetId: ID.profile, IsActive: true, PermissionSetGroup: null,
    PermissionSet: { Label: 'X00e', IsOwnedByProfile: true, Profile: { Name: 'Sales' }, PermissionsViewAllData: false, PermissionsModifyAllData: false },
  });
  const profile = { Label: 'X00e', IsOwnedByProfile: true, Type: 'Profile' };
  const permission = (ParentId, SobjectType, Parent, access) => ({
    ParentId, SobjectType, Parent, PermissionsRead: true, PermissionsEdit: false, PermissionsDelete: false,
    PermissionsViewAllRecords: false, PermissionsModifyAllRecords: false, PermissionsViewAllFields: false, ...access,
  });
  const group = (Id, Name, Type, RelatedId = null, DoesIncludeBosses = false) => ({ Id, Name, Type, RelatedId, DoesIncludeBosses });
  return {
    objects: [
      { name: 'Account', keyPrefix: '001' }, { name: 'AccountShare', keyPrefix: null },
      { name: 'Project__c', keyPrefix: 'a00' }, { name: 'Task__c', keyPrefix: 'a01' },
    ],
    describes: {
      Account: {
        name: 'Account', label: 'Account',
        fields: [
          { name: 'Id' }, { name: 'Name', nameField: true, permissionable: false }, { name: 'OwnerId', type: 'reference' },
          { name: 'AnnualRevenue', permissionable: true }, { name: 'Score__c', permissionable: true, calculated: true },
        ],
      },
      AccountShare: { name: 'AccountShare', label: 'Account Share', fields: ['AccountId', 'UserOrGroupId', 'RowCause', 'AccountAccessLevel'].map((name) => ({ name })) },
      Task__c: {
        name: 'Task__c', label: 'Task',
        fields: [{ name: 'Id' }, { name: 'Name', nameField: true }, { name: 'Project__c', type: 'reference', cascadeDelete: true, relationshipOrder: 0, writeRequiresMasterRead: false }],
      },
    },
    tables: {
      User: [user(ID.boss, 'Boss', [ID.ceo, 'CEO']), user(ID.priya, 'Priya', [ID.other, 'Marketing']), user(ID.rahul, 'Rahul', [ID.rep, 'Rep']), user(ID.gone, 'Gone', null, false)],
      UserRole: [{ Id: ID.ceo, Name: 'CEO', ParentRoleId: null }, { Id: ID.rep, Name: 'Rep', ParentRoleId: ID.ceo }, { Id: ID.other, Name: 'Marketing', ParentRoleId: null }],
      Group: [
        group(ID.team, 'Key Accounts', 'Regular'), group(ID.inner, 'Inner', 'Regular'), group(ID.everyone, null, 'Organization'),
        group(ID.repRole, null, 'Role', ID.rep), group(ID.queue, 'Inbound', 'Queue'), group(ID.territory, 'EMEA', 'Territory'),
      ],
      GroupMember: [],
      EntityDefinition: [
        { QualifiedApiName: 'Account', InternalSharingModel: 'Private', ExternalSharingModel: 'Private' },
        { QualifiedApiName: 'Task__c', InternalSharingModel: 'ControlledByParent', ExternalSharingModel: 'ControlledByParent' },
      ],
      UserRecordAccess: [],
      PermissionSetAssignment: [ID.boss, ID.priya, ID.rahul, ID.gone].map(profileAssignment),
      ObjectPermissions: [permission(ID.profile, 'Account', profile, { PermissionsEdit: true }), permission(ID.profile, 'Task__c', profile, { PermissionsEdit: true })],
      FieldPermissions: [],
      RestrictionRule: [],
      Account: [{ Id: ID.account, Name: 'Acme', OwnerId: ID.rahul, Owner: { Name: 'Rahul' } }],
      AccountShare: [{ AccountId: ID.account, UserOrGroupId: ID.rahul, RowCause: 'Owner', AccountAccessLevel: 'All' }],
      Task__c: [{ Id: ID.task, Name: 'Kickoff', Project__c: ID.project }],
    },
  };
};
export const verdict = (UserId, RecordId, level) => ({ UserId, RecordId, HasReadAccess: level > 0, HasEditAccess: level > 1, HasDeleteAccess: level > 2 });
export const share = (UserOrGroupId, RowCause, AccountAccessLevel) => ({ AccountId: ID.account, UserOrGroupId, RowCause, AccountAccessLevel });
