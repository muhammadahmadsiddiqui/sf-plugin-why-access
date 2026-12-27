// Copies the compiled engine into the extension, so the browser and the CLI run the same code.
import { copyFileSync, mkdirSync } from 'node:fs';

mkdirSync('extension/engine', { recursive: true });
for (const file of ['engine.js', 'principals.js', 'soql.js']) copyFileSync(`lib/${file}`, `extension/engine/${file}`);
