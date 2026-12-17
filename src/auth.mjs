import { createServer } from 'node:http';
import { randomBytes, createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const scopes = ['playlist-read-private', 'playlist-modify-private'];
export const redirectUri = 'http://127.0.0.1:3000/callback';
const tokenPath = fileURLToPath(new URL('../.local/credentials.dpapi', import.meta.url));

// DPAPI binds persisted credentials to the current Windows user; tokens never enter MCP results.
export class WindowsTokenStore {
  crypt(value, decrypt = false) {
    if (process.platform !== 'win32') throw new Error('Credential storage requires Windows DPAPI.');
    const command = `[void][Reflection.Assembly]::LoadWithPartialName('System.Security'); $value = [Console]::In.ReadToEnd(); ` + (decrypt
      ? `[Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($value), $null, [Security.Cryptography.DataProtectionScope]::CurrentUser))`
      : `[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($value), $null, [Security.Cryptography.DataProtectionScope]::CurrentUser))`);
    const encoded = Buffer.from(command, 'utf16le').toString('base64');
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
      input: value, encoding: 'utf8', windowsHide: true, timeout: 10000,
    });
    if (result.error || result.status !== 0) {
      const reason = result.error?.code === 'ETIMEDOUT' ? 'timed out after 10 seconds'
        : result.error?.code ?? `process exited ${result.status}`;
      throw new Error(`Windows credential protection failed (${reason}).`);
    }
    return result.stdout.trim();
  }
  async load() {
    let text;
    try { text = await readFile(tokenPath, 'utf8'); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    return JSON.parse(this.crypt(text, true));
  }
  async save(tokens) {
    await mkdir(new URL('../.local/', import.meta.url), { recursive: true });
    const temporary = `${tokenPath}.${randomBytes(8).toString('hex')}.tmp`;
    await writeFile(temporary, this.crypt(JSON.stringify(tokens)), { mode: 0o600, flag: 'wx' });
    await rename(temporary, tokenPath);
  }
}

export class Auth {
  constructor({ clientId = process.env.SPOTIFY_CLIENT_ID, store = new WindowsTokenStore(), fetcher = fetch } = {}) {
    this.clientId = clientId;
    this.store = store;
    this.fetcher = fetcher;
    this.loginStatus = 'not_started';
  }
  checkClient() {
    if (!/^[a-f0-9]{32}$/i.test(this.clientId ?? '')) throw new Error('Set SPOTIFY_CLIENT_ID to your developer app Client ID. No client secret is used.');
  }
  async exchange(params) {
    const response = await this.fetcher('https://accounts.spotify.com/api/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: this.clientId, ...params }), signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) throw new Error(`Spotify token exchange failed (HTTP ${response.status}); sign in again if authorization was revoked.`);
    const data = await response.json();
    if (!data.access_token || !Number.isFinite(data.expires_in)) throw new Error('Invalid Spotify token response.');
    return { ...data, expires_at: Date.now() + data.expires_in * 1000, client_id: this.clientId };
  }
  async token(forceRefresh = false) {
    return (await this.session(forceRefresh)).token;
  }
  async storedSession() {
    this.checkClient();
    const tokens = await this.store.load();
    if (!tokens || tokens.client_id !== this.clientId) throw new Error('Spotify is not connected for this Client ID. Run begin_login.');
    // Preserve the login boundary even when Spotify rotates both tokens.
    const scope = tokens.catalog_scope ?? createHash('sha256')
      .update(JSON.stringify([this.clientId, tokens.refresh_token || tokens.access_token])).digest('hex');
    return { tokens, scope };
  }
  async catalogScope() {
    return (await this.storedSession()).scope;
  }
  async session(forceRefresh = false) {
    if (this.refreshing) return this.refreshing;
    const { tokens, scope } = await this.storedSession();
    if (this.refreshing) return this.refreshing;
    if (!forceRefresh && tokens.expires_at > Date.now() + 60000) return { token: tokens.access_token, scope };
    if (!tokens.refresh_token) throw new Error('No refresh token; run begin_login again.');
    this.refreshing = (async () => {
      const next = await this.exchange({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token });
      await this.store.save({ ...tokens, ...next, catalog_scope: scope, refresh_token: next.refresh_token || tokens.refresh_token });
      return { token: next.access_token, scope };
    })();
    try { return await this.refreshing; } finally { this.refreshing = null; }
  }
  async status() {
    this.checkClient();
    const stored = await this.store.load();
    return { configured: true, connected: !!stored && stored.client_id === this.clientId, login: this.loginStatus, redirectUri };
  }
  async beginLogin() {
    this.checkClient();
    if (this.server) throw new Error('Login is already waiting for browser authorization.');
    const verifier = randomBytes(48).toString('base64url');
    const state = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const url = new URL('https://accounts.spotify.com/authorize');
    url.search = new URLSearchParams({ client_id: this.clientId, response_type: 'code', redirect_uri: redirectUri,
      scope: scopes.join(' '), state, code_challenge_method: 'S256', code_challenge: challenge }).toString();
    let consumed = false;
    const server = createServer(async (request, response) => {
      const callback = new URL(request.url, redirectUri);
      response.setHeader('Cache-Control', 'no-store');
      response.setHeader('Content-Type', 'text/plain; charset=utf-8');
      if (request.method !== 'GET' || callback.pathname !== '/callback') { response.writeHead(404).end(); return; }
      if (callback.searchParams.get('state') !== state || consumed) { response.writeHead(400).end('Invalid login state.'); return; }
      consumed = true;
      clearTimeout(this.loginTimer);
      try {
        if (callback.searchParams.has('error') || !callback.searchParams.get('code')) throw new Error('Authorization was denied or no code was supplied.');
        const tokens = await this.exchange({ grant_type: 'authorization_code', code: callback.searchParams.get('code'), redirect_uri: redirectUri, code_verifier: verifier });
        if (!scopes.every(scope => (tokens.scope ?? '').split(' ').includes(scope))) throw new Error('Spotify did not grant the required playlist scopes.');
        await this.store.save({ ...tokens, catalog_scope: randomBytes(32).toString('hex') });
        this.loginStatus = 'authorized';
        response.end('Spotify connected. Return to Codex and ask it to check the connection.');
      } catch (error) {
        this.loginStatus = 'failed';
        response.writeHead(400).end(error.message);
      } finally { server.close(); this.server = null; }
    });
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(3000, '127.0.0.1', resolve); });
    this.server = server;
    this.loginStatus = 'waiting_for_user';
    this.loginTimer = setTimeout(() => { server.close(); this.server = null; this.loginStatus = 'expired'; }, 300000);
    this.loginTimer.unref();
    return { authorizationUrl: url.href, redirectUri, expiresInSeconds: 300, scopes };
  }
}
