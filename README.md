# sf-plugin-why-access

A Salesforce CLI plugin that answers "why can't this user see this record?", and "Rahul can, so why can't Priya?".

It only reads from the org, and there is nothing to deploy: it uses the org login you already have in the Salesforce CLI.

> **Status: 0.1.0, early version.** In a Developer Edition org, its explanation matched Salesforce's own answer in all 144 checks of a test setup: 4 users, 12 records, and read, edit and delete, with ownership, role hierarchy, a queue, a sharing rule, a manual share, nested groups and master-detail records. It hasn't been tried in a large org yet. If it gets something wrong, please open an issue.

## Use it

```bash
# Why can't Priya edit this account?
sf why access --target-org my-org --user priya@example.com --record 001000000000001AAA --action edit

# Rahul can see this field. Why can't Priya?
sf why access --target-org my-org --user priya@example.com --record 001000000000001AAA --field AnnualRevenue --compare-to rahul@example.com
```

```text
Priya can't read Account "Acme" (001000000000001AAA)
Profile: Sales | Role: Marketing | Record owner: Rahul

[ok] User
       The user is active
[ok] Object permission
       Read on Account in profile "Sales"
[NO] Record sharing
       Nothing shares this record with the user (org-wide default: Private).

Ways to fix it:
  - Add the user to public group "Key Accounts", which already has read access. This also gives everything else shared with it.
  - For this record only: share it manually with read access.
  - For many similar records: add a sharing rule.

...

What Rahul has and Priya doesn't:
  Record sharing
    - The user owns the record
    - Sharing rule: Read shared with role "Rep"
```

| Flag | |
|---|---|
| `-o, --target-org` | Org to read from. Uses your default org if you leave it out. |
| `-u, --user` | Username or Id of the user. |
| `-r, --record` | Id of the record. |
| `-a, --action` | `read` (default), `edit` or `delete`. |
| `-f, --field` | API name of a field to check as well. |
| `-c, --compare-to` | Username or Id of a second user. |
| `--json` | The full result as JSON, for scripts. |

Run it as an admin with **View Setup and Configuration** and **View All Data**. It can't explain records or settings that you can't see yourself. It needs API version 63.0 or later, which is the default unless you set an older one.

## Install

Needs Node.js 22 or later and the [Salesforce CLI](https://developer.salesforce.com/tools/salesforcecli).

```bash
git clone https://github.com/muhammadahmadsiddiqui/sf-plugin-why-access.git
cd sf-plugin-why-access
npm install
npm run build
sf plugins link .
```

## How it decides

Whether the user can access the record is Salesforce's own answer (`UserRecordAccess`), combined with the object permission, field-level security and whether the user is active. The plugin works out the reasons separately. When the two don't agree, it says so and keeps Salesforce's answer.

It explains: profiles, permission sets and groups, View All and Modify All, ownership, queues, org-wide defaults, role hierarchy, public groups (nested too), role shares, manual shares, sharing rules, teams, and master-detail parents.

## Not covered yet

- Territories, manager groups and Experience Cloud sharing sets. If a record is shared this way, the access is still reported correctly but the source is not explained.
- The name of the sharing rule. Salesforce doesn't store it on the share, so only the group or role is shown.
- Restriction rules are listed but not evaluated.
- Custom objects with "Grant Access Using Hierarchies" turned off. The setting isn't read, so a note tells you when Salesforce disagrees.
- Salesforce's internal users, such as Automated Process, which have no profile or permission sets to read.
- Objects without sharing settings, such as User or Product. The result is "might be able to".

[access-explainer](https://github.com/akshit-1313/access-explainer) covers more of these cases and has been tested in real orgs. It is a good choice if you can install a package in the org.

## Development

```bash
npm test
```
