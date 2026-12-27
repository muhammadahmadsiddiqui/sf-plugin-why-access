import type { Connection } from '@salesforce/core';
import type { OrgClient, Row } from './types.js';

const MAX_ROWS = 50_000;

export const connectionClient = (connection: Connection): OrgClient => {
  const fetchAll = async (soql: string, tooling: boolean): Promise<Row[]> => {
    const result = await connection.autoFetchQuery(soql, { tooling, maxFetch: MAX_ROWS });
    // An explanation based on part of the rows could be wrong, so stop instead
    if (result.records.length < result.totalSize) {
      throw new Error(`Only ${result.records.length} of ${result.totalSize} rows could be read for: ${soql.slice(0, 120)}`);
    }
    return result.records as Row[];
  };
  return {
    query: (soql) => fetchAll(soql, false),
    toolingQuery: (soql) => fetchAll(soql, true),
    describeGlobal: async () => (await connection.describeGlobal()).sobjects,
    describe: async (object) => connection.describe(object),
  };
};
