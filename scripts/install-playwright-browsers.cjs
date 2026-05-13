#!/usr/bin/env node

const { spawnSync } = require('node:child_process');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const cliPath = path.join(root, 'node_modules', 'playwright', 'cli.js');
const browsersPath = path.join(root, 'playwright-browsers');

const result = spawnSync(process.execPath, [cliPath, 'install', 'chromium'], {
  cwd: root,
  stdio: 'inherit',
  env: {
    ...process.env,
    PLAYWRIGHT_BROWSERS_PATH: browsersPath,
  },
});

process.exit(result.status ?? 1);
