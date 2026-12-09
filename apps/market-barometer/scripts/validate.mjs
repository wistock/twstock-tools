// node scripts/validate.mjs [檔案]
import fs from 'node:fs';
import { validate } from '../lib/validate.mjs';
import { dataFile } from '../lib/paths.mjs';
const file = process.argv[2] || dataFile('today.json');
const errors = validate(JSON.parse(fs.readFileSync(file, 'utf8')));
if (errors.length) {
  console.error(`✗ ${file}\n${errors.join('\n')}`);
  process.exit(1);
}
console.log(`✓ ${file} 格式正確`);
