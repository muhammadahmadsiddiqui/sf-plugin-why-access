import { chunk, inList } from './soql.js';
const ROLE_GROUPS = ['Role', 'RoleAndSubordinates', 'RoleAndSubordinatesInternal'];
const roleGroupLabel = (type, role) => type === 'Role' ? `role "${role}"` : `role "${role}" and subordinates`;
export const isInternal = (user) => user.UserType === 'Standard';
/** Works out how a user is reached by a share given to a user, group, queue or role. */
export class Principals {
    client;
    user;
    /** Group Id -> how the user belongs to it */
    memberOf = new Map();
    roles = new Map();
    subordinateRoles = new Set();
    constructor(client, user) {
        this.client = client;
        this.user = user;
    }
    static async load(client, user) {
        const result = new Principals(client, user);
        await result.loadRoles();
        await result.loadGroups();
        return result;
    }
    /**
     * Explains how the user gets what was shared with each of these Ids.
     * Ids that do not reach the user are absent from the result.
     */
    async explain(ids) {
        const result = new Map();
        const pending = [];
        for (const id of new Set(ids)) {
            if (id === this.user.Id)
                result.set(id, 'the user directly');
            else if (this.memberOf.has(id))
                result.set(id, this.memberOf.get(id));
            else
                pending.push(id);
        }
        if (pending.length > 0 && this.subordinateRoles.size > 0) {
            for (const [id, how] of await this.throughHierarchy(pending))
                result.set(id, how);
        }
        return result;
    }
    async loadRoles() {
        if (!this.user.UserRoleId)
            return;
        const roles = await this.client.query('SELECT Id, Name, ParentRoleId FROM UserRole');
        const children = new Map();
        for (const role of roles) {
            this.roles.set(role.Id, role);
            if (role.ParentRoleId)
                children.set(role.ParentRoleId, [...(children.get(role.ParentRoleId) ?? []), role.Id]);
        }
        const queue = [...(children.get(this.user.UserRoleId) ?? [])];
        while (queue.length > 0) {
            const id = queue.pop();
            if (this.subordinateRoles.has(id))
                continue;
            this.subordinateRoles.add(id);
            queue.push(...(children.get(id) ?? []));
        }
    }
    async loadGroups() {
        const ownAndAbove = [];
        let roleId = this.user.UserRoleId;
        while (roleId && !ownAndAbove.includes(roleId)) {
            ownAndAbove.push(roleId);
            roleId = this.roles.get(roleId)?.ParentRoleId ?? null;
        }
        if (ownAndAbove.length > 0) {
            const groups = await this.client.query(`SELECT Id, Type, RelatedId FROM Group WHERE RelatedId IN ${inList(ownAndAbove)} AND Type IN ${inList(ROLE_GROUPS)}`);
            for (const group of groups) {
                if (group.Type === 'Role' && group.RelatedId !== this.user.UserRoleId)
                    continue;
                if (group.Type === 'RoleAndSubordinatesInternal' && !isInternal(this.user))
                    continue;
                this.memberOf.set(group.Id, roleGroupLabel(group.Type, this.roles.get(group.RelatedId)?.Name ?? group.RelatedId));
            }
        }
        if (isInternal(this.user)) {
            const everyone = await this.client.query("SELECT Id FROM Group WHERE Type = 'Organization'");
            for (const group of everyone)
                this.memberOf.set(group.Id, 'all internal users');
        }
        // Public groups and queues can contain other groups, so walk up until nothing new is found
        let frontier = [this.user.Id, ...this.memberOf.keys()];
        while (frontier.length > 0) {
            const found = [];
            for (const ids of chunk(frontier)) {
                const members = await this.client.query(`SELECT GroupId, UserOrGroupId, Group.Name, Group.Type FROM GroupMember WHERE UserOrGroupId IN ${inList(ids)}`);
                for (const member of members) {
                    if (this.memberOf.has(member.GroupId))
                        continue;
                    const through = this.memberOf.get(member.UserOrGroupId);
                    this.memberOf.set(member.GroupId, describeGroup(member.Group) + (through ? ` (through ${through})` : ''));
                    found.push(member.GroupId);
                }
            }
            frontier = found;
        }
    }
    /** Finds the shares given to someone below the user in the role hierarchy. */
    async throughHierarchy(ids) {
        const result = new Map();
        const users = ids.filter((id) => id.startsWith('005'));
        for (const [id, name] of await this.subordinates(users))
            result.set(id, `${name}, below the user in the role hierarchy`);
        for (const part of chunk(ids.filter((id) => id.startsWith('00G')))) {
            const groups = await this.client.query(`SELECT Id, Name, Type, RelatedId, DoesIncludeBosses FROM Group WHERE Id IN ${inList(part)}`);
            for (const group of groups) {
                if (ROLE_GROUPS.includes(group.Type)) {
                    if (this.subordinateRoles.has(group.RelatedId)) {
                        const label = roleGroupLabel(group.Type, this.roles.get(group.RelatedId).Name);
                        result.set(group.Id, `${label}, below the user in the role hierarchy`);
                    }
                }
                else if (group.DoesIncludeBosses && (await this.hasSubordinateMember(group.Id))) {
                    result.set(group.Id, `${describeGroup(group)}, which has a member below the user in the role hierarchy`);
                }
            }
        }
        return result;
    }
    async hasSubordinateMember(groupId) {
        const seen = new Set([groupId]);
        let frontier = [groupId];
        while (frontier.length > 0) {
            const members = [];
            for (const ids of chunk(frontier)) {
                const rows = await this.client.query(`SELECT UserOrGroupId FROM GroupMember WHERE GroupId IN ${inList(ids)}`);
                members.push(...rows.map((row) => row.UserOrGroupId));
            }
            if ((await this.subordinates(members.filter((id) => id.startsWith('005')))).size > 0)
                return true;
            const groups = members.filter((id) => id.startsWith('00G') && !seen.has(id));
            groups.forEach((id) => seen.add(id));
            for (const ids of chunk(groups)) {
                const rows = await this.client.query(`SELECT Id, Type, RelatedId FROM Group WHERE Id IN ${inList(ids)}`);
                if (rows.some((row) => ROLE_GROUPS.includes(row.Type) && this.subordinateRoles.has(row.RelatedId)))
                    return true;
            }
            frontier = groups;
        }
        return false;
    }
    async subordinates(userIds) {
        const result = new Map();
        for (const ids of chunk([...new Set(userIds)])) {
            const rows = await this.client.query(`SELECT Id, Name, UserRoleId FROM User WHERE Id IN ${inList(ids)}`);
            for (const row of rows)
                if (this.subordinateRoles.has(row.UserRoleId))
                    result.set(row.Id, row.Name);
        }
        return result;
    }
}
export const describeGroup = (group) => `${group.Type === 'Queue' ? 'queue' : group.Type === 'Regular' ? 'public group' : `${group.Type} group`} "${group.Name}"`;
