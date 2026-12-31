// Runs every *.test.cjs in its own Electron-as-Node process, in parallel.
const path = require('node:path');
const fs = require('node:fs');
const { run } = require('node:test');
const { spec } = require('node:test/reporters');

const only = process.argv.slice(2);
const files = fs.readdirSync(__dirname)
  .filter((name) => name.endsWith('.test.cjs') && (!only.length || only.some((part) => name.includes(part))))
  .map((name) => path.join(__dirname, name));
run({ files, concurrency: 4, timeout: 120_000, execArgv: ['--require', path.join(__dirname, 'helpers/electron-mock.cjs')] })
  .on('test:fail', () => { process.exitCode = 1; })
  .compose(new spec())
  .pipe(process.stdout);
