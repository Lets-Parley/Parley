// Run from the repo root after building parley:ci on a Linux Docker host.
// --render-only checks both operator files without a daemon. Never print
// resolved environments, sign-in URLs, cookies, tokens or container logs.
import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { once } from 'node:events'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

const dir = mkdtempSync(join(tmpdir(), 'parley-auth-'))
const project = 'parley-auth-' + randomBytes(6).toString('hex')
const base = 'http://127.0.0.1:8080'
const sample = readFileSync('.env.example', 'utf8')
  .replace(/^POSTGRES_PASSWORD=.*$/m, 'POSTGRES_PASSWORD=smoke')
  .replace(/^BASE_URL=.*$/m, 'BASE_URL=' + base)
const secret = randomBytes(24).toString('hex')
const file = '/run/secrets/parley.conf'
const client = 'parley-test'

function env(settings) {
  const lines = Object.entries(settings).map(([k, v]) => k + '=' + v)
  writeFileSync(join(dir, '.env'), [sample, ...lines, 'UNRELATED=omit', ''].join('\n'))
}

// Isolate the test from the runner's Compose project and auth settings.
async function docker(args, failure) {
  try {
    const { stdout } = await run('docker', args, {
      timeout: 150_000, env: { PATH: process.env.PATH, HOME: process.env.HOME },
    })
    assert.ok(!failure, 'expected startup refusal for ' + failure)
    return stdout.trim()
  } catch (err) {
    if (failure && err.code > 0 && (err.stdout + err.stderr).includes(failure)) return
    // Node's child process errors include the full command output.
    assert.fail(failure ? 'expected startup refusal for ' + failure : 'docker failed during ' + args.at(-1))
  }
}

function compose(manifest, ...overlays) {
  const flags = [manifest, ...overlays].flatMap(path => ['-f', path])
  return (args, failure) => docker(['compose', '-p', project, '--env-file', join(dir, '.env'), ...flags, ...args], failure)
}

// An existing override may supply sign-in via the service's env_file. A
// blank or null environment entry in the base manifest would erase it.
function serviceEnv(settings) {
  const path = join(dir, 'auth.env')
  writeFileSync(path, Object.entries(settings).map(([k, v]) => k + '=' + v).join('\n') + '\n')
  const overlay = join(dir, 'service.json')
  writeFileSync(overlay, JSON.stringify({ services: { app: { env_file: [path] } } }))
  return overlay
}

async function checkMapping(manifest) {
  const settings = {
    AUTH_MODE: 'oidc', OIDC_ISSUER: 'https://issuer.invalid', OIDC_CLIENT_ID: client,
    OIDC_CLIENT_SECRET: secret, OIDC_SCOPES: 'profile groups', OIDC_ORG_CLAIM: 'teams',
    PARLEY_DEFAULT_ORG_CLAIM: 'dev', PARLEY_BOOTSTRAP_ADMIN: 'https://issuer.invalid|test',
    PARLEY_CONFIG_FILE: file,
  }
  env(settings)
  const render = ['config', '--format', 'json']
  const { app, db } = JSON.parse(await compose(manifest)(render)).services
  for (const [key, value] of Object.entries(settings)) {
    assert.ok(app.environment[key] === value, 'wrong or missing ' + key)
    assert.ok(!(key in db.environment), 'db received ' + key)
  }
  for (const key of ['POSTGRES_PASSWORD', 'UNRELATED']) {
    assert.ok(!(key in app.environment), 'app received ' + key)
  }
  const withServiceFile = compose(manifest, serviceEnv(settings))
  env({})
  const inherited = JSON.parse(await withServiceFile(render)).services.app.environment
  for (const [key, value] of Object.entries(settings)) {
    assert.ok(inherited[key] === value, 'service env_file lost ' + key)
  }
  env({ OIDC_CLIENT_ID: 'override' })
  const mixed = JSON.parse(await withServiceFile(render)).services.app.environment
  assert.ok(mixed.AUTH_MODE === 'oidc' && mixed.OIDC_CLIENT_ID === 'override', 'mixed settings lost')
}

// Only the app on the disposable bridge needs discovery, token and key
// endpoints. The test plays the browser and approves a single synthetic user.
async function provider(host) {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const encode = obj => Buffer.from(JSON.stringify(obj)).toString('base64url')
  const idp = createServer(async (req, res) => {
    const issuer = idp.issuer
    res.setHeader('Content-Type', 'application/json')
    if (req.url === '/.well-known/openid-configuration') {
      res.end(JSON.stringify({
        issuer, authorization_endpoint: issuer + '/authorize', token_endpoint: issuer + '/token',
        jwks_uri: issuer + '/keys', id_token_signing_alg_values_supported: ['RS256'],
      }))
    } else if (req.url === '/keys') {
      res.end(JSON.stringify({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'test', alg: 'RS256', use: 'sig' }] }))
    } else if (req.url === '/token') {
      let body = ''
      for await (const chunk of req) body += chunk
      const form = new URLSearchParams(body)
      const basic = 'Basic ' + Buffer.from(client + ':' + idp.secret).toString('base64')
      if (!form.get('code_verifier') || (req.headers.authorization !== basic &&
        (form.get('client_id') !== client || (form.get('client_secret') || '') !== idp.secret))) {
        res.writeHead(400).end()
        return
      }
      const now = Math.floor(Date.now() / 1000)
      const payload = encode({ alg: 'RS256', kid: 'test' }) + '.' + encode({
        iss: issuer, sub: 'test', aud: client, iat: now, exp: now + 60, nonce: idp.nonce, name: 'Compose Test',
      })
      const jwt = payload + '.' + sign('RSA-SHA256', Buffer.from(payload), privateKey).toString('base64url')
      res.end(JSON.stringify({ access_token: 'test', token_type: 'Bearer', id_token: jwt }))
    } else {
      res.writeHead(404).end()
    }
  })
  idp.listen(0, host)
  await once(idp, 'listening')
  idp.issuer = 'http://' + host + ':' + idp.address().port
  return idp
}

function request(path, options) {
  // The same address serves a new container after each configuration change.
  return fetch(base + path, {
    redirect: 'manual', signal: AbortSignal.timeout(10_000), ...options,
    headers: { ...options?.headers, Connection: 'close' },
  })
}

function cookie(response, name) {
  const value = response.headers.getSetCookie().find(c => c.startsWith(name + '='))
  assert.ok(value, 'missing ' + name + ' cookie')
  return value.split(';')[0]
}

async function checkMode(mode) {
  const auth = await request('/api/auth')
  assert.equal(auth.status, 200)
  assert.equal((await auth.json()).mode, mode)
  const anonymous = await request('/api/me', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify({ name: 'Visitor' }),
  })
  assert.equal(anonymous.status, mode === 'open' ? 201 : 403)
  if (mode === 'open') return cookie(anonymous, 'parley_session')
}

async function signIn(idp, expectedSecret, scopes) {
  await checkMode('oidc')
  const login = await request('/auth/login')
  assert.equal(login.status, 302)
  const location = new URL(login.headers.get('location'))
  assert.ok(location.origin === idp.issuer)
  const q = location.searchParams
  assert.equal(q.get('scope'), scopes)
  assert.ok(q.get('state') && q.get('nonce'))
  idp.nonce = q.get('nonce')
  idp.secret = expectedSecret
  const callback = await request('/auth/callback?code=test&state=' + encodeURIComponent(q.get('state')), {
    headers: { Cookie: cookie(login, 'parley_signin') },
  })
  assert.equal(callback.status, 302)
  const me = await request('/api/me', { headers: { Cookie: cookie(callback, 'parley_session') } })
  assert.equal(me.status, 200)
  assert.ok((await me.json()).name === 'Compose Test', 'session did not resolve to the signed-in user')
}

async function smoke(manifest) {
  const stack = compose(manifest, 'docker-compose.ci.yml')
  const up = ['up', '-d', '--wait', '--wait-timeout', '120']
  let idp
  try {
    env({})
    await stack(up)
    const oldSession = await checkMode('open')
    const previous = () => request('/api/me', { headers: { Cookie: oldSession } })
    assert.equal((await previous()).status, 200)
    const gateway = await docker(['network', 'inspect', project + '_default', '--format', '{{(index .IPAM.Config 0).Gateway}}'])
    idp = await provider(gateway)
    const oidc = { AUTH_MODE: 'oidc', OIDC_CLIENT_ID: client, OIDC_ISSUER: idp.issuer }
    env(oidc)
    await stack([...up, '--no-deps', 'app'])
    await signIn(idp, '', 'openid profile email')
    assert.equal((await previous()).status, 401)

    env({})
    const service = serviceEnv({ ...oidc, OIDC_CLIENT_SECRET: secret })
    await compose(manifest, 'docker-compose.ci.yml', service)([...up, '--no-deps', 'app'])
    await signIn(idp, secret, 'openid profile email')

    // A nonempty environment setting wins. Omitted settings (including the
    // mode) must still be read from the mounted file.
    const configFile = join(dir, 'parley.conf')
    writeFileSync(configFile, [
      'AUTH_MODE=oidc', 'OIDC_CLIENT_ID=overridden', 'OIDC_ISSUER=' + idp.issuer,
      'OIDC_CLIENT_SECRET=' + secret, 'OIDC_SCOPES=profile groups', '',
    ].join('\n'))
    // mkdtemp keeps the parent private. UID 65532 in the container needs
    // read access to this synthetic fixture even under a restrictive umask.
    chmodSync(configFile, 0o444)
    const mount = join(dir, 'mount.json')
    const volumes = [configFile + ':' + file + ':ro']
    writeFileSync(mount, JSON.stringify({ services: { app: { volumes } } }))
    env({ PARLEY_CONFIG_FILE: file, OIDC_CLIENT_ID: client })
    const mounted = compose(manifest, 'docker-compose.ci.yml', mount)
    const model = JSON.parse(await mounted(['config', '--format', 'json']))
    assert.ok(model.services.app.volumes.some(v => v.target === file && v.read_only))
    await mounted([...up, '--no-deps', 'app'])
    await signIn(idp, secret, 'openid profile groups')

    rmSync(configFile)
    for (const [key, value, reason] of [
      ['AUTH_MODE', 'typo', 'is not one of open, oidc'],
      ['OIDC_CLIENT_ID', '', 'OIDC_CLIENT_ID is not set'],
      ['OIDC_ISSUER', '', 'OIDC_ISSUER is not set'],
    ]) {
      env({ ...oidc, [key]: value })
      await stack(['run', '--rm', '-T', '--no-deps', 'app'], reason)
    }
  } finally {
    idp?.close()
    await stack(['down', '-v'])
  }
}

try {
  execFileSync('sh', ['scripts/render-release-manifests.sh', 'v1.2.3', 'sha256:' + 'a'.repeat(64), dir])
  for (const manifest of ['docker-compose.yml', join(dir, 'parley-v1.2.3-compose.yml')]) {
    console.log('Checking auth in ' + manifest)
    await checkMapping(manifest)
    if (!process.argv.includes('--render-only')) await smoke(manifest)
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}
