# Why Access for Salesforce

**Why can't Priya see this record? Mia can!** Open the record, pick the person, and get the reason and the ways to fix it.

A browser extension for Chrome, Edge and Firefox. Nothing to install in your org, and it only reads.

![Why Priya can't read a record: her permissions are fine, but nothing shares the record with her](docs/why.png)

## How it works

1. Open any record in Lightning and click **Why access?** on the right edge.

   ![The button on a record page](docs/button.png)

2. Pick who, and what they want to do: read, edit or delete. You can add a field too.

3. Compare with someone who does have access, to see exactly what they have that the first person doesn't.

   ![Comparing Priya with Mia](docs/compare.png)

It checks four things in order: is the user active, object permissions, record sharing, and field-level security. For each one it names the source: the profile, permission set, role, public group, queue, manual share or parent record.

## Install

It isn't in the browser stores, so you load it yourself. It takes about a minute.

**Chrome or Edge**

1. Download [why-access-chrome.zip](https://github.com/muhammadahmadsiddiqui/sf-plugin-why-access/releases/latest/download/why-access-chrome.zip) and unzip it. Keep the folder, because the browser runs the extension from there.
2. Open `chrome://extensions` or `edge://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and choose the unzipped folder.
4. Reload your Salesforce tab.

**Firefox**

1. Download [why-access-firefox.zip](https://github.com/muhammadahmadsiddiqui/sf-plugin-why-access/releases/latest/download/why-access-firefox.zip).
2. Open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on** and choose the zip. Firefox removes it when you close the browser.
3. Reload your Salesforce tab.

Run it as an admin with **View Setup and Configuration** and **View All Data**. It can't explain records or settings that you can't see yourself.

## Is it safe?

- It uses the Salesforce session you already have in the browser, and sends it only to your own org.
- It only sends GET requests, so it can't change anything.
- There are no analytics and no other servers. Nothing is stored. See the [privacy policy](PRIVACY.md).
- It runs only on `lightning.force.com` pages and `my.salesforce.com`.

## How far can you trust it?

Whether someone can access the record is Salesforce's own answer (`UserRecordAccess`), combined with the object permission, field-level security and whether the user is active. The reasons are worked out separately. When the two don't agree, it says so and keeps Salesforce's answer.

In a Developer Edition org, the reasons matched Salesforce's answer in all 144 checks of a test setup: 4 users, 12 records, and read, edit and delete, with ownership, role hierarchy, a queue, a sharing rule, a manual share, nested groups and master-detail records. It hasn't been tried in a large org yet. If it gets something wrong, please [open an issue](https://github.com/muhammadahmadsiddiqui/sf-plugin-why-access/issues).

### Not covered yet

- Territories, manager groups and Experience Cloud sharing sets. The access is still reported correctly, but the source is not explained.
- The name of the sharing rule. Salesforce doesn't store it on the share, so only the group or role is shown.
- Restriction rules are listed but not evaluated.
- Custom objects with "Grant Access Using Hierarchies" turned off. The setting isn't read, so a note tells you when Salesforce disagrees.
- Salesforce's internal users, such as Automated Process, which have no profile or permission sets to read.
- Objects without sharing settings, such as User or Product. The result is "might be able to".

[access-explainer](https://github.com/akshit-1313/access-explainer) covers more of these cases. It is a good choice if you can install a package in the org.

## Command line

The same checks are available as a Salesforce CLI plugin, which is handy for scripts. It needs Node.js 22 or later and the [Salesforce CLI](https://developer.salesforce.com/tools/salesforcecli).

```bash
git clone https://github.com/muhammadahmadsiddiqui/sf-plugin-why-access.git
cd sf-plugin-why-access
npm install
npm run build
sf plugins link .

# Why can't Priya edit this account?
sf why access --target-org my-org --user priya@example.com --record 001000000000001AAA --action edit

# Rahul can see this field. Why can't Priya?
sf why access --target-org my-org --user priya@example.com --record 001000000000001AAA --field AnnualRevenue --compare-to rahul@example.com
```

Add `--json` for the full result. `sf why access --help` lists every option.

## Development

`npm test` runs the tests. After changing something in `src`, run `npm run build:extension` to copy it into the extension.
