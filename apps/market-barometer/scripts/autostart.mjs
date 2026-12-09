#!/usr/bin/env node
// node scripts/autostart.mjs install|remove [--dry]
import path from 'node:path';
import { autostart } from '@stocktools/kit';
const [, , cmd = 'install', ...flags] = process.argv;
try {
  autostart(
    cmd,
    { id: 'market-barometer', title: 'Market Barometer dashboard', dir: path.resolve(import.meta.dirname, '..') },
    { dry: flags.includes('--dry') },
  );
} catch (e) {
  console.error(`✗ ${e.message}`);
  process.exit(1);
}
