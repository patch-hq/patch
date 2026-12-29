// The test setup's kept .deb files come out of a cache. Nothing in it may be installed unless Ubuntu
// signed for it, so these change one thing at a time in a set signed with a throwaway key.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('../.github/actions/ci-setup/kept-debs.sh', import.meta.url))
const has = (tool) => spawnSync('sh', ['-c', `command -v ${tool}`]).status === 0
const skip = has('gpg') && has('gpgv') && has('sha256sum') ? false : 'needs gpg, gpgv and sha256sum'
const sha = (text) => createHash('sha256').update(text).digest('hex')
let root

before(() => {
  if (skip) return
  root = mkdtempSync(join(tmpdir(), 'kd-'))
  const home = join(root, 'gpg')
  mkdirSync(home, { mode: 0o700 })
  const gpg = (...args) => execFileSync('gpg', ['--homedir', home, '--batch', '--quiet', '--passphrase', '', ...args], { stdio: 'pipe' })
  gpg('--quick-gen-key', 'test@example.com', 'ed25519', 'sign', 'never')
  writeFileSync(join(root, 'key.gpg'), gpg('--export'))
  mkdirSync(join(root, 'set', 'index'), { recursive: true })
  writeFileSync(join(root, 'set', 'one.deb'), 'the package')
  const packages = `Package: one\nSHA256: ${sha('the package')}\n`
  writeFileSync(join(root, 'set/index/u_main_binary-amd64_Packages'), packages)
  writeFileSync(join(root, 'release'), `Origin: Test\nMD5Sum:\n ${sha('md5')} 1 x\nSHA256:\n ${sha(packages)} ${packages.length} main/binary-amd64/Packages\n`)
  gpg('--clearsign', '--output', join(root, 'set/index/u_InRelease'), join(root, 'release'))
  // Stands in for sudo, and records what would have been installed.
  mkdirSync(join(root, 'bin'))
  writeFileSync(join(root, 'bin/sudo'), `#!/bin/sh\necho "$@" > "${root}/installed"\n`, { mode: 0o755 })
})
after(() => root && rmSync(root, { recursive: true, force: true }))

function install(change) {
  const dir = join(root, 'try')
  rmSync(dir, { recursive: true, force: true })
  rmSync(join(root, 'installed'), { force: true })
  cpSync(join(root, 'set'), dir, { recursive: true })
  change(dir)
  const run = spawnSync('bash', [script, 'install', dir], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}`, UBUNTU_KEYRING: join(root, 'key.gpg') },
  })
  return { status: run.status, output: run.stdout + run.stderr, installed: existsSync(join(root, 'installed')) }
}

test('a set that is signed for is installed', { skip }, () => {
  const run = install(() => {})
  assert.equal(run.status, 0, run.output)
  assert.ok(run.installed)
})

const packagesFile = 'index/u_main_binary-amd64_Packages'
const stranger = (dir) => {
  writeFileSync(join(dir, 'two.deb'), 'a stranger')
  appendFileSync(join(dir, packagesFile), `Package: two\nSHA256: ${sha('a stranger')}\n`)
}
const refused = {
  'a package that was changed': (dir) => writeFileSync(join(dir, 'one.deb'), 'the packagE'),
  'a package no list names': (dir) => writeFileSync(join(dir, 'two.deb'), 'a stranger'),
  'a package list that was changed to name it': stranger,
  'a release file that was changed': (dir) => {
    const file = join(dir, 'index/u_InRelease')
    writeFileSync(file, readFileSync(file, 'utf8').replace('Origin: Test', 'Origin: Best'))
  },
  'a changed list named only outside the signature': (dir) => {
    stranger(dir)
    appendFileSync(join(dir, 'index/u_InRelease'), `SHA256:\n ${sha(readFileSync(join(dir, packagesFile)))} 1 x\n`)
  },
  'a set with no signed index': (dir) => rmSync(join(dir, 'index'), { recursive: true }),
  'a set with no packages': (dir) => rmSync(join(dir, 'one.deb')),
}
for (const [name, change] of Object.entries(refused))
  test(`refused, and nothing installed: ${name}`, { skip }, () => {
    const run = install(change)
    assert.notEqual(run.status, 0, run.output)
    assert.match(run.output, /::error::kept packages/)
    assert.equal(run.installed, false)
  })
