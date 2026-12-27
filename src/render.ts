import type { Comparison, LayerName, Report } from './types.js';

const LAYERS: Record<LayerName, string> = {
  user: 'User', object: 'Object permission', record: 'Record sharing', field: 'Field-level security',
};

const headline = (report: Report): string => {
  const verb = report.allowed === null ? `might be able to ${report.action}` : `${report.allowed ? 'can' : "can't"} ${report.action}`;
  const what = report.field ? `${report.field} on ` : '';
  const name = report.record.name ? ` "${report.record.name}"` : '';
  return `${report.user.name} ${verb} ${what}${report.record.object}${name} (${report.record.id})`;
};

export const render = (report: Report): string => {
  const lines = [
    '',
    headline(report),
    `Profile: ${report.user.profile ?? 'none'} | Role: ${report.user.role ?? 'none'} | Record owner: ${report.record.owner ?? 'n/a'}`,
    '',
  ];
  for (const layer of report.layers) {
    lines.push(`${layer.ok === null ? '[?]  ' : layer.ok ? '[ok] ' : '[NO] '}${LAYERS[layer.name]}`);
    if (layer.blocker) lines.push(`       ${layer.blocker}`);
    lines.push(...layer.grantedBy.map((source) => `       ${source}`));
  }
  const fixes = report.layers.flatMap((layer) => layer.suggestions);
  if (fixes.length > 0) lines.push('', 'Ways to fix it:', ...fixes.map((fix) => `  - ${fix}`));
  if (report.notes.length > 0) lines.push('', 'Notes:', ...report.notes.map((note) => `  - ${note}`));
  return [...lines, ''].join('\n');
};

export const renderComparison = ({ user, comparedTo, differences }: Comparison): string => {
  const lines = [render(user), '-'.repeat(60), render(comparedTo), '-'.repeat(60), ''];
  if (user.allowed === comparedTo.allowed && differences.length === 0) {
    lines.push(`No difference: ${user.user.name} and ${comparedTo.user.name} get the same result.`);
  } else if (differences.length === 0) {
    lines.push(`Nothing that ${comparedTo.user.name} has is missing for ${user.user.name}.`);
  } else {
    lines.push(`What ${comparedTo.user.name} has and ${user.user.name} doesn't:`);
    for (const { layer, grantedBy } of differences) {
      lines.push(`  ${LAYERS[layer]}`, ...(grantedBy.length > 0 ? grantedBy : ['source not found']).map((source) => `    - ${source}`));
    }
  }
  return [...lines, ''].join('\n');
};
