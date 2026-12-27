import { quote } from './engine/soql.js';

/** A LIKE pattern that finds the text anywhere. % and _ are wildcards, so they are escaped. */
export const contains = (text) => `'%${quote(text).slice(1, -1).replace(/[%_]/g, '\\$&')}%'`;
