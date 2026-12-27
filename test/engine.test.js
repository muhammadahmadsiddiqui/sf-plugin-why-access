import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { compare, explain } from '../lib/engine.js';
import { quote, toId18 } from '../lib/soql.js';
import { ID, fakeClient, makeOrg, share, verdict } from './fake-org.js';

let org;
beforeEach(() => { org = makeOrg(); });
const ask = (user, more = {}) => explain(fakeClient(org), { user, record: ID.account, action: 'read', ...more });
const layer = (report, name) => report.layers.find((candidate) => candidate.name === name);
const allow = (userId, level, record = ID.account) => org.tables.UserRecordAccess.push(verdict(userId, record, level));
const member = (UserOrGroupId, GroupId) =>
  org.tables.GroupMember.push({ UserOrGroupId, GroupId, Group: org.tables.Group.find((group) => group.Id === GroupId) });
const assign = (AssigneeId, PermissionSetId, more = {}, set = {}) =>
  org.tables.PermissionSetAssignment.push({
    AssigneeId, PermissionSetId, IsActive: true, PermissionSetGroup: null, ...more,
    PermissionSet: { Label: 'Extra', IsOwnedByProfile: false, Profile: null, PermissionsViewAllData: false, PermissionsModifyAllData: false, ...set },
  });
const extra = { Label: 'Extra', IsOwnedByProfile: false, Type: 'Regular' };

describe('record sharing', () => {
  it('explains access by ownership', async () => {
    allow(ID.rahul, 3);
    const report = await ask('rahul@example.com');
    assert.equal(report.allowed, true);
    assert.deepEqual(layer(report, 'record').grantedBy, ['The user owns the record']);
    assert.deepEqual(report.notes, []);
  });

  it('explains access through the role hierarchy above the owner', async () => {
    allow(ID.boss, 3);
    const report = await ask(ID.boss);
    assert.match(layer(report, 'record').grantedBy[0], /Record owner: Rahul, below the user/);
  });

  it('says that nothing shares the record, and names a group that already has access', async () => {
    allow(ID.priya, 0);
    org.tables.AccountShare.push(share(ID.team, 'Rule', 'Edit'));
    const report = await ask('priya@example.com', { action: 'edit' });
    assert.equal(report.allowed, false);
    assert.match(layer(report, 'record').blocker, /Nothing shares this record.*Private/);
    assert.match(layer(report, 'record').suggestions[0], /public group "Key Accounts"/);
  });

  it('follows nested groups', async () => {
    allow(ID.priya, 2);
    member(ID.priya, ID.inner);
    member(ID.inner, ID.team);
    org.tables.AccountShare.push(share(ID.team, 'Rule', 'Edit'));
    const [source] = layer(await ask(ID.priya, { action: 'edit' }), 'record').grantedBy;
    assert.equal(source, 'Sharing rule: Edit shared with public group "Key Accounts" (through public group "Inner")');
  });

  it('stops on groups that contain each other', async () => {
    allow(ID.priya, 0);
    member(ID.priya, ID.inner);
    member(ID.inner, ID.team);
    member(ID.team, ID.inner);
    assert.equal((await ask(ID.priya)).allowed, false);
  });

  it('gives access above a group member only when the group grants it to the hierarchy', async () => {
    allow(ID.boss, 1);
    org.tables.Account[0].OwnerId = ID.priya;
    org.tables.AccountShare = [share(ID.team, 'Manual', 'Read')];
    member(ID.rahul, ID.team);
    assert.deepEqual(layer(await ask(ID.boss), 'record').grantedBy, []);
    org.tables.Group[0].DoesIncludeBosses = true;
    assert.match(layer(await ask(ID.boss), 'record').grantedBy[0], /Manual share.*has a member below the user/);
  });

  it('reads role shares, own and below', async () => {
    org.tables.Account[0].OwnerId = ID.priya;
    org.tables.AccountShare = [share(ID.repRole, 'Rule', 'Read')];
    allow(ID.rahul, 1);
    allow(ID.boss, 1);
    assert.match(layer(await ask(ID.rahul), 'record').grantedBy[0], /shared with role "Rep"$/);
    assert.match(layer(await ask(ID.boss), 'record').grantedBy[0], /role "Rep", below the user/);
  });

  it('explains queue ownership', async () => {
    Object.assign(org.tables.Account[0], { OwnerId: ID.queue, Owner: { Name: 'Inbound' } });
    member(ID.priya, ID.queue);
    allow(ID.priya, 3);
    assert.deepEqual(layer(await ask(ID.priya), 'record').grantedBy, ['Record owner: queue "Inbound"']);
  });

  it('says when a share gives less than needed', async () => {
    allow(ID.priya, 1);
    org.tables.AccountShare.push(share(ID.priya, 'Manual', 'Read'));
    assert.match(layer(await ask(ID.priya, { action: 'edit' }), 'record').blocker, /less than edit access: Manual share: Read/);
  });

  it('uses the external default for external users', async () => {
    org.tables.EntityDefinition[0].InternalSharingModel = 'ReadWrite';
    org.tables.User[1].UserType = 'PowerPartner';
    allow(ID.priya, 0);
    assert.match(layer(await ask(ID.priya), 'record').blocker, /default: Private/);
  });

  it('reports the parent of a detail record', async () => {
    allow(ID.priya, 0, ID.task);
    allow(ID.priya, 1, ID.project);
    const report = await ask(ID.priya, { record: ID.task, action: 'edit' });
    assert.equal(report.allowed, false);
    assert.match(report.notes[0], /Project__c\): the user can't edit it/);
    assert.deepEqual(layer(report, 'record').suggestions, ['Fix the access to the parent record.']);
  });
});

describe('when the explanation and Salesforce disagree', () => {
  it('keeps the answer of Salesforce and says that the source was not found', async () => {
    allow(ID.priya, 1);
    org.tables.AccountShare.push(share(ID.territory, 'Territory', 'Read'));
    const report = await ask(ID.priya);
    assert.equal(report.allowed, true);
    assert.match(report.notes.join(), /could not find where it comes from/);
    assert.match(report.notes.join(), /Territory group "EMEA"/);
  });

  it('does not turn an expected grant into access', async () => {
    allow(ID.rahul, 0);
    const report = await ask(ID.rahul);
    assert.equal(report.allowed, false);
    assert.match(report.notes[0], /Salesforce says no/);
  });

  it('leaves the answer open without a verdict', async () => {
    assert.equal((await ask(ID.rahul)).allowed, null);
  });

  it('warns about restriction rules, and when they cannot be read', async () => {
    allow(ID.rahul, 3);
    org.tables.RestrictionRule.push({ MasterLabel: 'Only EMEA', TargetEntity: 'Account', IsActive: true, EnforcementType: 'Restrict' });
    assert.match((await ask(ID.rahul)).notes[0], /Only EMEA/);
    const client = { ...fakeClient(org), toolingQuery: async () => { throw new Error('no access'); } };
    assert.match((await explain(client, { user: ID.rahul, record: ID.account, action: 'read' })).notes[0], /could not be read/);
  });
});

describe('permissions', () => {
  it('names the missing object permission and the sets that have it, without the ones with Modify All', async () => {
    allow(ID.rahul, 2);
    const row = { SobjectType: 'Account', PermissionsRead: true, PermissionsEdit: true, PermissionsDelete: true, PermissionsViewAllRecords: false, PermissionsModifyAllRecords: false };
    org.tables.ObjectPermissions.push(
      { ...row, ParentId: ID.extra, Parent: extra },
      { ...row, ParentId: ID.group, PermissionsModifyAllRecords: true, Parent: { ...extra, Label: 'Too Much' } }
    );
    const object = layer(await ask(ID.rahul, { action: 'delete' }), 'object');
    assert.equal(object.ok, false);
    assert.match(object.suggestions[1], /already give it: Extra\./);
  });

  it('does not blame sharing when only the object permission is missing', async () => {
    allow(ID.rahul, 0);
    org.tables.ObjectPermissions = [];
    const report = await ask(ID.rahul);
    assert.equal(layer(report, 'object').ok, false);
    assert.equal(layer(report, 'record').ok, true);
    assert.equal(report.allowed, false);
  });

  it('View All Data gives read but not edit', async () => {
    allow(ID.priya, 1);
    assign(ID.priya, ID.extra, {}, { PermissionsViewAllData: true });
    assert.equal((await ask(ID.priya)).allowed, true);
    org.tables.ObjectPermissions = [];
    assert.equal(layer(await ask(ID.priya), 'object').ok, true);
    assert.equal(layer(await ask(ID.priya, { action: 'edit' }), 'object').ok, false);
  });

  it('does not count an inactive assignment', async () => {
    allow(ID.priya, 0);
    assign(ID.priya, ID.extra, { IsActive: false }, { PermissionsModifyAllData: true });
    org.tables.ObjectPermissions = [];
    const report = await ask(ID.priya);
    assert.equal(layer(report, 'object').ok, false);
    assert.match(report.notes[0], /not active.*"Extra"/);
  });

  it('checks field-level security separately, even with Modify All Data', async () => {
    allow(ID.priya, 3);
    assign(ID.priya, ID.extra, { PermissionSetGroup: { MasterLabel: 'Admins' } }, { PermissionsModifyAllData: true });
    const denied = await ask(ID.priya, { field: 'annualrevenue' });
    assert.equal(denied.field, 'AnnualRevenue');
    assert.equal(denied.allowed, false);
    org.tables.FieldPermissions.push({ ParentId: ID.extra, SobjectType: 'Account', Field: 'Account.AnnualRevenue', PermissionsRead: true, PermissionsEdit: false, Parent: extra });
    const report = await ask(ID.priya, { field: 'AnnualRevenue' });
    assert.deepEqual(layer(report, 'field').grantedBy, ['Read on Account.AnnualRevenue in permission set group "Admins"']);
    assert.equal((await ask(ID.priya, { field: 'AnnualRevenue', action: 'edit' })).allowed, false);
  });

  it('says nobody can edit a formula, and that Name follows the object', async () => {
    allow(ID.rahul, 3);
    assert.match(layer(await ask(ID.rahul, { field: 'Score__c', action: 'edit' }), 'field').blocker, /nobody can edit/);
    assert.equal((await ask(ID.rahul, { field: 'Name' })).allowed, true);
  });

  it('an inactive user has no access', async () => {
    allow(ID.gone, 3);
    assert.equal((await ask(ID.gone)).allowed, false);
  });
});

describe('compare', () => {
  it('shows only what the other user has and this one lacks', async () => {
    allow(ID.priya, 0);
    allow(ID.rahul, 3);
    const result = await compare(fakeClient(org), { user: ID.priya, compareTo: ID.rahul, record: ID.account, action: 'read' });
    assert.deepEqual(result.differences, [{ layer: 'record', grantedBy: ['The user owns the record'] }]);
  });
});

describe('input', () => {
  it('escapes quotes and backslashes', () => assert.equal(quote("a\\'b"), "'a\\\\\\'b'"));
  it('converts a 15-character Id', () => assert.equal(toId18('0015g00000BVk7D'), '0015g00000BVk7DAAT'));
  it('accepts a 15-character record Id', async () => {
    allow(ID.rahul, 3);
    assert.equal((await ask(ID.rahul, { record: ID.account.slice(0, 15) })).allowed, true);
  });
  it('gives clear errors', async () => {
    await assert.rejects(ask('nobody@example.com'), /No user found/);
    await assert.rejects(ask(ID.rahul, { record: 'nope' }), /not a Salesforce record Id/);
    await assert.rejects(ask(ID.rahul, { record: '001000000000099AAA' }), /was not found/);
    await assert.rejects(ask(ID.rahul, { record: 'zzz000000000099AAA' }), /No object found/);
    await assert.rejects(ask(ID.rahul, { field: 'Nope__c' }), /has no field/);
    await assert.rejects(ask(ID.rahul, { field: 'Name', action: 'delete' }), /not deleted/);
    org.tables.PermissionSetAssignment = [];
    await assert.rejects(ask(ID.rahul), /View Setup and Configuration/);
    org.tables.User[2].Profile = null;
    await assert.rejects(ask(ID.rahul), /internal Salesforce user/);
  });
});
