import { Flags, SfCommand } from '@salesforce/sf-plugins-core';
import { connectionClient } from '../../client.js';
import { compare, explain } from '../../engine.js';
import { render, renderComparison } from '../../render.js';
import type { Action, Comparison, Report } from '../../types.js';


export default class WhyAccess extends SfCommand<Report | Comparison> {
  public static readonly summary = "Explain why a user can or can't read, edit or delete a record or a field.";
  public static readonly description =
    "Checks each layer in turn (user, object permissions, record sharing, field-level security), shows what grants or blocks access, and suggests how to fix it. Whether the user can access the record is Salesforce's own answer (UserRecordAccess); the plugin works out the reasons. It only reads from the org. Run it as an admin, because records and settings you can't see can't be explained.";
  public static readonly examples = [
    "Why can't Priya edit this account?\n<%= config.bin %> <%= command.id %> --target-org prod --user priya@example.com --record 001000000000001AAA --action edit",
    'Why can Rahul see this field and Priya not?\n<%= config.bin %> <%= command.id %> --target-org prod --user priya@example.com --record 001000000000001AAA --field AnnualRevenue --compare-to rahul@example.com',
  ];
  public static readonly flags = {
    'target-org': Flags.requiredOrg(),
    'api-version': Flags.orgApiVersion(),
    user: Flags.string({ char: 'u', required: true, summary: 'Username or Id of the user.' }),
    record: Flags.string({ char: 'r', required: true, summary: 'Id of the record.' }),
    action: Flags.option({
      char: 'a',
      options: ['read', 'edit', 'delete'] as const,
      default: 'read' as const,
      summary: 'What the user is trying to do.',
    })(),
    field: Flags.string({ char: 'f', summary: 'API name of a field to check as well.' }),
    'compare-to': Flags.string({ char: 'c', summary: 'Username or Id of a user whose access you want to compare with.' }),
  };

  public async run(): Promise<Report | Comparison> {
    const { flags } = await this.parse(WhyAccess);
    const client = connectionClient(flags['target-org'].getConnection(flags['api-version']));
    const request = { record: flags.record, action: flags.action as Action, field: flags.field };

    this.spinner.start('Checking access');
    if (flags['compare-to']) {
      const comparison = await compare(client, { ...request, user: flags.user, compareTo: flags['compare-to'] });
      this.spinner.stop();
      this.log(renderComparison(comparison));
      return comparison;
    }
    const report = await explain(client, { ...request, user: flags.user });
    this.spinner.stop();
    this.log(render(report));
    return report;
  }
}
