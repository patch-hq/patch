// For tests only: a home folder with nothing in it, as on a computer that has never run Patch.

const { execFileSync } = require('node:child_process');
const { mkdirSync, mkdtempSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

const BARE_PATH = '/usr/bin:/bin:/usr/sbin:/sbin';

function blankComputer() {
  const root = mkdtempSync(join(tmpdir(), 'patch-blank-'));
  const home = join(root, 'home');
  mkdirSync(home);
  if (process.platform === 'darwin') {
    // Every Mac account has a login keychain; without one macOS stops the app to ask for it.
    const keychain = join(home, 'Library', 'Keychains', 'login.keychain-db');
    mkdirSync(join(home, 'Library', 'Keychains'), { recursive: true });
    mkdirSync(join(home, 'Library', 'Preferences'));
    const env = { HOME: home, PATH: BARE_PATH };
    execFileSync('security', ['create-keychain', '-p', '', keychain], { env });
    execFileSync('security', ['default-keychain', '-s', keychain], { env });
  }
  return { home, userData: join(root, 'user-data') };
}

module.exports = { blankComputer, BARE_PATH };
