import { spawnSync } from 'node:child_process';
import { lstatSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

function cleanTestDirectory(tempRoot, testDirectory) {
  const directory = lstatSync(testDirectory, { throwIfNoEntry: false });
  if (!directory) return;
  if (!directory.isDirectory() || dirname(testDirectory) !== tempRoot ||
      !basename(testDirectory).startsWith('git-center-test-') ||
      realpathSync(testDirectory) !== testDirectory) {
    throw new Error('Unexpected test directory');
  }

  const pending = [testDirectory];
  while (pending.length) {
    const path = pending.pop();
    const entry = lstatSync(path);
    if (entry.isSymbolicLink()) throw new Error('Link found at ' + path);
    if (entry.isDirectory()) {
      for (const name of readdirSync(path)) pending.push(join(path, name));
    }
  }
  rmSync(testDirectory, { recursive: true, maxRetries: 3, retryDelay: 100 });
  if (lstatSync(testDirectory, { throwIfNoEntry: false })) {
    throw new Error('Test directory still exists');
  }
}

const [command, ...args] = process.argv.slice(2);
if (!command) {
  console.error('Usage: node run-test.mjs <command> [args...]');
  process.exitCode = 2;
} else {
  const tempRoot = realpathSync(tmpdir());
  const testDirectory = mkdtempSync(join(tempRoot, 'git-center-test-'));
  console.log('Git Center test directory: ' + testDirectory);
  try {
    const result = spawnSync(command, args, {
      stdio: 'inherit',
      env: { ...process.env, GIT_CENTER_TEST_DIR: testDirectory }
    });
    if (result.error) throw result.error;
    if (result.signal) throw new Error('Test terminated by ' + result.signal);
    process.exitCode = result.status ?? 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    try {
      cleanTestDirectory(tempRoot, testDirectory);
    } catch (error) {
      console.error('Unable to clean ' + testDirectory + '. ' + error.message);
      if (!process.exitCode) process.exitCode = 1;
    }
  }
}
