/** The calls the engine needs, on top of a function that reads one REST API path. */
export const connect = async (get) => {
  const versions = await get('/services/data/');
  const data = versions.at(-1).url;

  const fetchAll = async (path, soql) => {
    let page = await get(`${data}/${path}?q=${encodeURIComponent(soql)}`);
    const total = page.totalSize;
    const rows = [...page.records];
    while (!page.done && page.nextRecordsUrl && rows.length < 50_000) {
      page = await get(page.nextRecordsUrl);
      rows.push(...page.records);
    }
    // An explanation based on part of the rows could be wrong, so stop instead
    if (rows.length < total) throw new Error(`Only ${rows.length} of ${total} rows could be read.`);
    return rows;
  };

  return {
    query: (soql) => fetchAll('query', soql),
    toolingQuery: (soql) => fetchAll('tooling/query', soql),
    describeGlobal: async () => (await get(`${data}/sobjects/`)).sobjects,
    describe: (object) => get(`${data}/sobjects/${encodeURIComponent(object)}/describe/`),
  };
};
