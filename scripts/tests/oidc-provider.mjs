import { generateKeyPairSync, sign } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'

// Only the app on the disposable bridge needs discovery, token and key
// endpoints. Tests register one synthetic identity and nonce per authorization code.
export async function provider(host, client = 'parley-test') {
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
      const user = idp.users.get(form.get('code'))
      if (!user) return res.writeHead(400).end()
      idp.users.delete(form.get('code'))
      const now = Math.floor(Date.now() / 1000)
      const payload = encode({ alg: 'RS256', kid: 'test' }) + '.' + encode({
        iss: issuer, sub: user.sub, aud: client, iat: now, exp: now + 60, nonce: user.nonce, name: user.name, groups: user.groups,
      })
      const jwt = payload + '.' + sign('RSA-SHA256', Buffer.from(payload), privateKey).toString('base64url')
      res.end(JSON.stringify({ access_token: 'test', token_type: 'Bearer', id_token: jwt }))
    } else {
      res.writeHead(404).end()
    }
  })
  idp.users = new Map()
  idp.listen(0, host)
  await once(idp, 'listening')
  idp.issuer = 'http://' + host + ':' + idp.address().port
  return idp
}
