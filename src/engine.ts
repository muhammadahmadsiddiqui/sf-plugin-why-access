import { Principals, describeGroup, isInternal } from './principals.js';
import { chunk, inList, isId, quote, toId18 } from './soql.js';
import type { Action, Comparison, Layer, Level, OrgClient, Reason, Report, Row } from './types.js';

export type Request = { user: string; record: string; action: Action; field?: string };

const NEEDED: Record<Action, Level> = { read: 1, edit: 2, delete: 3 };
const SHARE_LEVELS: Record<string, Level> = { Read: 1, Edit: 2, All: 3 };
// Both the names used by the API reference and the ones seen in metadata
const DEFAULT_LEVELS: Record<string, Level> = {
  None: 0, Private: 0, Read: 1, Edit: 2, ReadWrite: 2, ReadWriteTransfer: 2, FullAccess: 3,
};
const ROW_CAUSES: Record<string, string> = {
  Manual: 'manual share',
  Rule: 'sharing rule',
  Team: 'team',
  ImplicitChild: 'access to the parent account',
  ImplicitParent: 'access to a child record',
  ImplicitPerson: 'person account',
  Territory: 'territory',
  TerritoryManual: 'territory',
  TerritoryRule: 'territory',
  Territory2AssociationManual: 'territory',
  Territory2Forecast: 'territory',
};

type Assignment = { id: string; label: string; viewAll: boolean; modifyAll: boolean };
type Target = {
  object: string;
  label: string;
  fields: Row[];
  row: Row;
  hasOwner: boolean;
  hasShares: string | null;
  sharingModel: Row | null;
};

export const compare = async (
  client: OrgClient,
  request: Request & { compareTo: string }
): Promise<Comparison> => {
  const [user, comparedTo] = await Promise.all([
    explain(client, request),
    explain(client, { ...request, user: request.compareTo }),
  ]);
  const differences = user.layers.flatMap((layer) => {
    const other = comparedTo.layers.find((candidate) => candidate.name === layer.name);
    return layer.ok === false && other?.ok ? [{ layer: layer.name, grantedBy: other.grantedBy }] : [];
  });
  return { user, comparedTo, differences };
};

export const explain = async (client: OrgClient, request: Request): Promise<Report> => {
  if (!isId(request.record)) throw new Error(`"${request.record}" is not a Salesforce record Id.`);
  if (request.field && request.action === 'delete') {
    throw new Error('A field can be read or edited, not deleted. Use --action read or edit with --field.');
  }
  const [user, target] = await Promise.all([findUser(client, request.user), findTarget(client, toId18(request.record))]);
  const field = request.field ? findField(target, request.field) : null;
  const { action } = request;
  const notes: string[] = [];

  const [{ assignments, inactive }, verdict] = await Promise.all([
    findAssignments(client, user),
    findVerdict(client, user.Id, target.row.Id),
  ]);
  if (inactive.length > 0) notes.push(`Assigned but not active, so not counted: ${inactive.join(', ')}.`);

  const objectPermissions = await findObjectPermissions(client, target.object, assignments);
  const objectLayer = await checkObject(client, target, action, assignments, objectPermissions);
  const recordLayer = await checkRecord({
    client, user, target, action, assignments, objectPermissions, verdict, notes, objectOk: objectLayer.ok === true,
  });
  const layers: Layer[] = [checkUser(user), objectLayer, recordLayer];
  if (field) layers.push(await checkField(client, target, field, action, assignments, objectPermissions));
  if (recordLayer.ok !== false) await noteRestrictionRules(client, target, notes);

  return {
    user: {
      id: user.Id, name: user.Name, username: user.Username,
      profile: user.Profile?.Name ?? null, role: user.UserRole?.Name ?? null,
    },
    record: {
      id: target.row.Id,
      object: target.object,
      name: nameOf(target),
      owner: target.row.Owner?.Name ?? null,
    },
    field: field?.name ?? null,
    action,
    allowed: layers.some((layer) => layer.ok === false) ? false : layers.some((layer) => layer.ok === null) ? null : true,
    salesforceVerdict: verdict,
    layers,
    notes,
  };
};

// ---------------------------------------------------------------- lookups

const findUser = async (client: OrgClient, value: string): Promise<Row> => {
  const filter = isId(value) && value.startsWith('005') ? `Id = ${quote(value)}` : `Username = ${quote(value)}`;
  const [user] = await client.query(
    `SELECT Id, Name, Username, IsActive, UserType, UserRoleId, UserRole.Name, Profile.Name FROM User WHERE ${filter}`
  );
  if (!user) throw new Error(`No user found for "${value}". Use the full username or the user Id.`);
  return user;
};

const findTarget = async (client: OrgClient, id: string): Promise<Target> => {
  const objects = await client.describeGlobal();
  const object = objects.find((candidate) => candidate.keyPrefix === id.slice(0, 3))?.name;
  if (!object) throw new Error(`No object found for record Id ${id}. Check the Id and that you can access the object.`);

  const { label, fields } = await client.describe(object);
  const hasOwner = fields.some((field) => field.name === 'OwnerId');
  const nameField = fields.find((field) => field.nameField)?.name as string | undefined;
  const parents = parentFields(object, fields).map((field) => field.name as string);
  const columns = new Set(['Id', ...(nameField ? [nameField] : []), ...(hasOwner ? ['OwnerId', 'Owner.Name'] : []), ...parents]);
  const [[row], [sharingModel]] = await Promise.all([
    client.query(`SELECT ${[...columns].join(', ')} FROM ${object} WHERE Id = ${quote(id)}`),
    client.query(
      `SELECT QualifiedApiName, InternalSharingModel, ExternalSharingModel FROM EntityDefinition WHERE QualifiedApiName = ${quote(object)}`
    ),
  ]);
  if (!row) throw new Error(`${label} ${id} was not found. It may be deleted, or you may not have access to it yourself.`);

  const shareObject = object.endsWith('__c') ? object.replace(/__c$/, '__Share') : `${object}Share`;
  const hasShares = objects.some((candidate) => candidate.name === shareObject) ? shareObject : null;
  return { object, label, fields, row, hasOwner, hasShares, sharingModel: sharingModel ?? null };
};

const nameOf = (target: Target): string | null => {
  const field = target.fields.find((candidate) => candidate.nameField)?.name;
  return field ? target.row[field] ?? null : null;
};

const findField = (target: Target, name: string): Row => {
  const field = target.fields.find((candidate) => candidate.name.toLowerCase() === name.toLowerCase());
  if (!field) {
    throw new Error(`${target.object} has no field "${name}", or you can't see it yourself. Use the API name, for example Region__c.`);
  }
  return field;
};

const findVerdict = async (client: OrgClient, userId: string, recordId: string): Promise<Report['salesforceVerdict']> => {
  const [row] = await client.query(
    `SELECT RecordId, HasReadAccess, HasEditAccess, HasDeleteAccess FROM UserRecordAccess WHERE UserId = ${quote(userId)} AND RecordId = ${quote(recordId)}`
  );
  return row ? { read: row.HasReadAccess, edit: row.HasEditAccess, delete: row.HasDeleteAccess } : null;
};

const findAssignments = async (
  client: OrgClient,
  user: Row
): Promise<{ assignments: Assignment[]; inactive: string[] }> => {
  const rows = await client.query(
    `SELECT PermissionSetId, IsActive, PermissionSet.Label, PermissionSet.IsOwnedByProfile, PermissionSet.Profile.Name, PermissionSet.PermissionsViewAllData, PermissionSet.PermissionsModifyAllData, PermissionSetGroup.MasterLabel FROM PermissionSetAssignment WHERE AssigneeId = ${quote(user.Id)}`
  );
  if (rows.length === 0 && !user.Profile) {
    throw new Error(`${user.Name} is an internal Salesforce user without a profile or permission sets, so its access can't be explained.`);
  }
  // Every other user has at least the permission set that belongs to their profile
  if (rows.length === 0) {
    throw new Error(`The permissions of ${user.Username} can't be read. You need the "View Setup and Configuration" permission.`);
  }
  const all = rows.map((row) => ({
    active: row.IsActive !== false,
    id: row.PermissionSetId as string,
    label: row.PermissionSet.IsOwnedByProfile
      ? `profile "${row.PermissionSet.Profile?.Name ?? user.Profile?.Name}"`
      : row.PermissionSetGroup
        ? `permission set group "${row.PermissionSetGroup.MasterLabel}"`
        : `permission set "${row.PermissionSet.Label}"`,
    viewAll: row.PermissionSet.PermissionsViewAllData === true,
    modifyAll: row.PermissionSet.PermissionsModifyAllData === true,
  }));
  return {
    assignments: all.filter((assignment) => assignment.active),
    inactive: all.filter((assignment) => !assignment.active).map((assignment) => assignment.label),
  };
};

const findObjectPermissions = async (client: OrgClient, object: string, assignments: Assignment[]): Promise<Row[]> => {
  const rows: Row[] = [];
  for (const ids of chunk(assignments.map((assignment) => assignment.id))) {
    rows.push(
      ...(await client.query(
        `SELECT ParentId, PermissionsRead, PermissionsEdit, PermissionsDelete, PermissionsViewAllRecords, PermissionsModifyAllRecords, PermissionsViewAllFields FROM ObjectPermissions WHERE SobjectType = ${quote(object)} AND ParentId IN ${inList(ids)}`
      ))
    );
  }
  return rows;
};

// ---------------------------------------------------------------- layers

const checkUser = (user: Row): Layer => ({
  name: 'user',
  ok: user.IsActive,
  grantedBy: user.IsActive ? ['The user is active'] : [],
  ...(user.IsActive ? {} : { blocker: 'The user is inactive and cannot log in.' }),
  suggestions: user.IsActive ? [] : ['Activate the user.'],
});

const PERMISSION: Record<Action, string> = { read: 'PermissionsRead', edit: 'PermissionsEdit', delete: 'PermissionsDelete' };
const capitalize = (text: string): string => text[0].toUpperCase() + text.slice(1);

const checkObject = async (
  client: OrgClient,
  target: Target,
  action: Action,
  assignments: Assignment[],
  permissions: Row[]
): Promise<Layer> => {
  const grantedBy = assignments.flatMap((assignment) => {
    if (assignment.modifyAll) return [`Modify All Data in ${assignment.label}`];
    if (assignment.viewAll && action === 'read') return [`View All Data in ${assignment.label}`];
    return permissions.some((row) => row.ParentId === assignment.id && row[PERMISSION[action]])
      ? [`${capitalize(action)} on ${target.object} in ${assignment.label}`]
      : [];
  });
  if (grantedBy.length > 0) return { name: 'object', ok: true, grantedBy, suggestions: [] };

  const candidates = await client.query(
    `SELECT Parent.Label, PermissionsViewAllRecords, PermissionsModifyAllRecords FROM ObjectPermissions WHERE SobjectType = ${quote(target.object)} AND ${PERMISSION[action]} = true AND Parent.IsOwnedByProfile = false AND Parent.Type != 'Group'`
  );
  return {
    name: 'object',
    ok: false,
    grantedBy,
    blocker: `No profile or permission set of the user gives ${capitalize(action)} on ${target.object}.`,
    suggestions: [
      `Give ${capitalize(action)} on ${target.object} through a permission set.`,
      ...existingSets(
        candidates
          .filter((row) => !row.PermissionsViewAllRecords && !row.PermissionsModifyAllRecords)
          .map((row) => row.Parent.Label)
      ),
    ],
  };
};

const checkField = async (
  client: OrgClient,
  target: Target,
  field: Row,
  action: Action,
  assignments: Assignment[],
  objectPermissions: Row[]
): Promise<Layer> => {
  const fullName = `${target.object}.${field.name}`;
  if (action === 'edit' && (field.calculated || field.autoNumber)) {
    return {
      name: 'field', ok: false, grantedBy: [], suggestions: [],
      blocker: `${fullName} is ${field.calculated ? 'calculated' : 'an auto number'}, so nobody can edit it.`,
    };
  }
  if (!field.permissionable) {
    return {
      name: 'field', ok: true, suggestions: [],
      grantedBy: [`${fullName} has no field-level security, so it follows the object permission`],
    };
  }
  const permission = action === 'read' ? 'PermissionsRead' : 'PermissionsEdit';
  const rows: Row[] = [];
  for (const ids of chunk(assignments.map((assignment) => assignment.id))) {
    rows.push(
      ...(await client.query(
        `SELECT ParentId, PermissionsRead, PermissionsEdit FROM FieldPermissions WHERE SobjectType = ${quote(target.object)} AND Field = ${quote(fullName)} AND ParentId IN ${inList(ids)}`
      ))
    );
  }
  const grantedBy = assignments.flatMap((assignment) => {
    if (rows.some((row) => row.ParentId === assignment.id && row[permission])) {
      return [`${capitalize(action)} on ${fullName} in ${assignment.label}`];
    }
    return action === 'read' && objectPermissions.some((row) => row.ParentId === assignment.id && row.PermissionsViewAllFields)
      ? [`View All Fields on ${target.object} in ${assignment.label}`]
      : [];
  });
  if (grantedBy.length > 0) return { name: 'field', ok: true, grantedBy, suggestions: [] };

  const candidates = await client.query(
    `SELECT Parent.Label FROM FieldPermissions WHERE SobjectType = ${quote(target.object)} AND Field = ${quote(fullName)} AND ${permission} = true AND Parent.IsOwnedByProfile = false AND Parent.Type != 'Group'`
  );
  return {
    name: 'field',
    ok: false,
    grantedBy,
    blocker: `No profile or permission set of the user gives ${capitalize(action)} on ${fullName}.`,
    suggestions: [
      `Give ${capitalize(action)} on ${fullName} through a permission set.`,
      ...existingSets(candidates.map((row) => row.Parent.Label)),
    ],
  };
};

const existingSets = (labels: string[]): string[] => {
  const unique = [...new Set(labels)].sort();
  if (unique.length === 0) return [];
  const more = unique.length > 5 ? ` and ${unique.length - 5} more` : '';
  return [
    `Permission sets that already give it: ${unique.slice(0, 5).join(', ')}${more}. Check what else they give before assigning one.`,
  ];
};

type RecordCheck = {
  client: OrgClient;
  user: Row;
  target: Target;
  action: Action;
  assignments: Assignment[];
  objectPermissions: Row[];
  verdict: Report['salesforceVerdict'];
  notes: string[];
  objectOk: boolean;
};

const checkRecord = async (check: RecordCheck): Promise<Layer> => {
  const { client, user, target, action, verdict, notes } = check;
  const needed = NEEDED[action];
  const model = sharingModelOf(user, target);
  const reasons: Reason[] = bypassReasons(check);
  let unread: string[] = [];
  let groupHints: string[] = [];

  if (model?.startsWith('ControlledBy')) {
    reasons.push(...(await parentReasons(check, model)));
  } else {
    if (model && DEFAULT_LEVELS[model]) {
      reasons.push({ source: `Org-wide default for ${target.object} is ${model}`, level: DEFAULT_LEVELS[model] });
    }
    const principals = await Principals.load(client, user);
    const shares = await findShares(client, target);
    const reached = await principals.explain([
      ...(target.hasOwner ? [target.row.OwnerId as string] : []),
      ...shares.map((share) => share.principal),
    ]);
    if (target.hasOwner && reached.has(target.row.OwnerId)) {
      const how = reached.get(target.row.OwnerId)!;
      reasons.push({ source: how === 'the user directly' ? 'The user owns the record' : `Record owner: ${how}`, level: 3 });
    }
    for (const share of shares) {
      const how = reached.get(share.principal);
      if (how) reasons.push({ source: `${share.cause}: ${share.levelName} shared with ${how}`, level: share.level });
    }
    ({ unread, groupHints } = await otherShares(client, shares, reached, needed));
  }

  const grantedBy = [...new Set(reasons.filter((reason) => reason.level >= needed).map((reason) => reason.source))];
  const explained = grantedBy.length > 0;
  // UserRecordAccess can say no because of the object permission, which is reported on its own layer
  const ok = verdict === null ? null : verdict[action] || (explained && !check.objectOk);

  if (verdict === null) {
    notes.push(`Salesforce gave no access verdict for ${target.object} records, so record access could not be confirmed.`);
  } else if (ok && !explained) {
    notes.push('Salesforce says the user has this record access, but the plugin could not find where it comes from.');
  } else if (!ok && explained) {
    notes.push(`Salesforce says no, although this looks like it should give access: ${grantedBy.join('; ')}.`);
  }
  if (!explained && unread.length > 0) {
    notes.push(`The record is also shared with groups the plugin does not resolve: ${unread.join(', ')}.`);
  }
  if (ok !== false) return { name: 'record', ok, grantedBy, suggestions: [] };

  const weaker = reasons.filter((reason) => reason.level > 0 && reason.level < needed).map((reason) => reason.source);
  return {
    name: 'record',
    ok,
    grantedBy: [],
    blocker:
      weaker.length > 0
        ? `Sharing gives the user less than ${action} access: ${[...new Set(weaker)].join('; ')}.`
        : model?.startsWith('ControlledBy')
          ? `Access comes from the parent record, and the user can't ${action} this one through it.`
          : `Nothing shares this record with the user${model ? ` (org-wide default: ${model})` : ''}.`,
    suggestions: recordSuggestions(target, action, model, groupHints),
  };
};

const sharingModelOf = (user: Row, target: Target): string | null =>
  target.sharingModel?.[isInternal(user) ? 'InternalSharingModel' : 'ExternalSharingModel'] ?? null;

const bypassReasons = ({ target, assignments, objectPermissions }: RecordCheck): Reason[] =>
  assignments.flatMap((assignment) => {
    const reasons: Reason[] = [];
    const row = objectPermissions.find((candidate) => candidate.ParentId === assignment.id);
    if (assignment.modifyAll) reasons.push({ source: `Modify All Data in ${assignment.label}`, level: 3 });
    else if (assignment.viewAll) reasons.push({ source: `View All Data in ${assignment.label}`, level: 1 });
    if (row?.PermissionsModifyAllRecords) {
      reasons.push({ source: `Modify All on ${target.object} in ${assignment.label}`, level: 3 });
    } else if (row?.PermissionsViewAllRecords) {
      reasons.push({ source: `View All on ${target.object} in ${assignment.label}`, level: 1 });
    }
    return reasons;
  });

/** The master-detail fields of a custom object, or the account of a contact. */
const parentFields = (object: string, fields: Row[]): Row[] =>
  object === 'Contact'
    ? fields.filter((field) => field.name === 'AccountId')
    : fields.filter(
        (field) => field.type === 'reference' && field.cascadeDelete && typeof field.relationshipOrder === 'number'
      );

const parentReasons = async ({ client, user, target, action, notes }: RecordCheck, model: string): Promise<Reason[]> => {
  const parents = parentFields(target.object, target.fields);
  if (model !== 'ControlledByParent' || parents.length === 0) {
    notes.push(`Access to ${target.object} is ${model}, which the plugin does not trace further.`);
    return [];
  }
  const results = await Promise.all(
    parents.map(async (field) => {
      const id = target.row[field.name] as string | null;
      if (!id) return { ok: false, text: `${field.name} is empty` };
      const verdict = await findVerdict(client, user.Id, id);
      const need: Action = action === 'read' || field.writeRequiresMasterRead ? 'read' : 'edit';
      notes.push(`Parent record ${id} (${field.name}): the user ${verdict?.[need] ? 'can' : "can't"} ${need} it. Run the command on it for the details.`);
      return { ok: verdict?.[need] === true, text: `${need} access to parent ${id} (${field.name})` };
    })
  );
  return results.every((result) => result.ok)
    ? [{ source: `Controlled by parent: ${results.map((result) => result.text).join(' and ')}`, level: NEEDED[action] }]
    : [];
};

type Share = { principal: string; cause: string; level: Level; levelName: string };

const findShares = async (client: OrgClient, target: Target): Promise<Share[]> => {
  if (!target.hasShares) return [];
  const { fields } = await client.describe(target.hasShares);
  const names = fields.map((field) => field.name as string);
  const parent = names.find((name) => name === 'ParentId' || name === `${target.object}Id`);
  const access = names.find((name) => name === 'AccessLevel' || name === `${target.object}AccessLevel`);
  if (!parent || !access) return [];
  const rows = await client.query(
    `SELECT UserOrGroupId, RowCause, ${access} FROM ${target.hasShares} WHERE ${parent} = ${quote(target.row.Id)}`
  );
  return rows
    .filter((row) => row.RowCause !== 'Owner') // the owner is read from the record itself
    .map((row) => ({
      principal: row.UserOrGroupId,
      cause: capitalize(ROW_CAUSES[row.RowCause] ?? `${row.RowCause}`),
      level: SHARE_LEVELS[row[access]] ?? 0,
      levelName: row[access],
    }));
};

/** Looks at the shares that do not reach the user, for hints on how to fix the access. */
const otherShares = async (
  client: OrgClient,
  shares: Share[],
  reached: Map<string, string>,
  needed: Level
): Promise<{ unread: string[]; groupHints: string[] }> => {
  const others = shares.filter((share) => !reached.has(share.principal) && share.principal.startsWith('00G'));
  const unread: string[] = [];
  const groupHints: string[] = [];
  for (const ids of chunk([...new Set(others.map((share) => share.principal))])) {
    for (const group of await client.query(`SELECT Id, Name, Type FROM Group WHERE Id IN ${inList(ids)}`)) {
      const level = Math.max(...others.filter((share) => share.principal === group.Id).map((share) => share.level));
      if (group.Type === 'Regular') {
        if (level >= needed) groupHints.push(describeGroup(group));
      } else if (/Territory|Manager|PRM|Customer|Participant|Collaboration/.test(group.Type)) {
        unread.push(describeGroup(group));
      }
    }
  }
  return { unread, groupHints };
};

const recordSuggestions = (target: Target, action: Action, model: string | null, groups: string[]): string[] => {
  if (model?.startsWith('ControlledBy')) return ['Fix the access to the parent record.'];
  if (action === 'delete') {
    return [
      `Only the owner, people above the owner in the role hierarchy, and users with Modify All can delete a ${target.label}. Ask one of them, or transfer the record.`,
    ];
  }
  return [
    ...groups.map((group) => `Add the user to ${group}, which already has ${action} access. This also gives everything else shared with it.`),
    `For this record only: share it manually with ${action} access.`,
    'For many similar records: add a sharing rule.',
  ];
};

const noteRestrictionRules = async (client: OrgClient, target: Target, notes: string[]): Promise<void> => {
  try {
    const rules = await client.toolingQuery(
      `SELECT MasterLabel FROM RestrictionRule WHERE TargetEntity = ${quote(target.object)} AND IsActive = true AND EnforcementType = 'Restrict'`
    );
    if (rules.length > 0) {
      notes.push(
        `Restriction rules on ${target.object} can still hide the record, and Salesforce's verdict ignores them: ${rules.map((rule) => rule.MasterLabel).join(', ')}.`
      );
    }
  } catch {
    notes.push('Restriction rules could not be read. If there are any on this object, they can still hide the record.');
  }
};
