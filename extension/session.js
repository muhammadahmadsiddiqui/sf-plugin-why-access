const DOMAIN = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.lightning\.force\.com$/;

/** The API lives on the My Domain host. Anything that isn't a Lightning host is refused. */
export const apiHost = (lightningHost) => {
  if (!DOMAIN.test(lightningHost)) throw new Error('This is not a Salesforce Lightning page.');
  return lightningHost.replace(/\.lightning\.force\.com$/, '.my.salesforce.com');
};

/** Reads from the org with the session you already have in this browser. Only GET requests are sent. */
export const get = async (lightningHost, path, { getCookie, fetch }) => {
  const base = `https://${apiHost(lightningHost)}`;
  if (!path.startsWith('/services/data/')) throw new Error('Only the Salesforce REST API can be read.');

  const session = await getCookie({ url: base, name: 'sid' });
  if (!session) throw new Error('No Salesforce session found. Log in to this org again, then reload the page.');
  const response = await fetch(base + path, {
    headers: { Authorization: `Bearer ${session.value}`, Accept: 'application/json' },
    credentials: 'omit',
    cache: 'no-store',
    redirect: 'error',
  });
  const body = await response.json().catch(() => null);
  if (response.ok && body) return body;
  if (response.status === 401) throw new Error('Your Salesforce session has expired. Log in again, then reload the page.');
  throw new Error(body?.[0]?.message ?? `Salesforce answered with status ${response.status}.`);
};
