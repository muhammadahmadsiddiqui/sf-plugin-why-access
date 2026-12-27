/** Escapes a value for a single-quoted SOQL string. Backslashes must go first. */
export const quote = (value: string): string => `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

export const inList = (values: Iterable<string>): string => `(${[...values].map(quote).join(',')})`;

export const chunk = <T>(items: T[], size = 200): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));

/** Converts a 15-character Id to its 18-character form, so Ids can be compared. */
export const toId18 = (id: string): string => {
  if (id.length !== 15) return id;
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ012345';
  const suffix = [0, 5, 10].map((start) => {
    const bits = [...id.slice(start, start + 5)].reduce((n, c, i) => (c >= 'A' && c <= 'Z' ? n | (1 << i) : n), 0);
    return alphabet[bits];
  });
  return id + suffix.join('');
};

export const isId = (value: string): boolean => /^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/.test(value);
