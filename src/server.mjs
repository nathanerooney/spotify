import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Auth } from './auth.mjs';
import { Spotify } from './spotify.mjs';
import { loadRecordingIndex } from './recording-discovery.mjs';

const auth = new Auth();
const cacheFile = fileURLToPath(new URL('../.local/spotify-catalog-v1.json', import.meta.url));
const spotify = new Spotify(auth, fetch, cacheFile);
const string = { type: 'string' };
const integer = { type: 'integer', minimum: 0 };
const definitions = [
  ['connection_status', 'Check local configuration and stored authorization without exposing credentials.', {}, [], true, () => auth.status()],
  ['begin_login', 'Start a five-minute loopback PKCE login and return a URL for the user to open. Does not open a browser.', {}, [], false, () => auth.beginLogin()],
  ['current_account', 'Verify the connected Spotify account through Spotify.', {}, [], true, () => spotify.me()],
  ['estimate_recording_requests', 'Offline lookup against saved recording IDs and fresh cached candidates. Return album pages and release searches before individual searches. Candidate leads still require historical review.',
    { recordings: { type: 'array', minItems: 1, maxItems: 2000, items: { type: 'object',
      required: ['id', 'title', 'artist'], properties: {
        id: string, title: string, artist: string, edition: string, releaseKey: string, isrc: string,
        spotifyTrackId: string, spotifyTrackUrl: string, spotifyAlbumId: string, spotifyAlbumUrl: string,
        spotifyTrackIds: { type: 'array', items: string }, excludeUris: { type: 'array', items: string },
        spotifyQuery: string,
      }, additionalProperties: false } } }, ['recordings'], true,
    a => spotify.discoveryEstimate(a.recordings, loadRecordingIndex())],
  ['search_tracks', 'Find recording candidates. Never assume the first result is the intended historical performance.', { query: string, limit: { type: 'integer', minimum: 1, maximum: 10 }, offset: integer }, ['query'], true, a => spotify.search(a.query, a.limit, a.offset)],
  ['get_album_tracks', 'Read one cached or live track-list page for a Spotify album ID. Compare candidates from the same edition together.',
    { albumId: string, offset: integer }, ['albumId'], true, a => spotify.albumTracks(a.albumId, a.offset)],
  ['request_diagnostics', 'Read local cache hit and live request counts plus Spotify cooldown status without an API call.', {}, [], true, () => spotify.diagnostics()],
  ['list_playlists', 'Read one page of the connected account playlist library.', { offset: integer }, [], true, a => spotify.playlists(a.offset)],
  ['get_playlist', 'Read every item in a playlist and check its snapshot is stable.', { playlistId: string }, ['playlistId'], true, a => spotify.playlist(a.playlistId)],
  ['plan_playlist', 'Validate explicitly selected track URIs with the cache and Spotify batch lookup, then preview a NEW private playlist in supplied order. Album release dates are not recording dates.',
    { name: string, description: string, uris: { type: 'array', minItems: 1, maxItems: 1000, items: string } }, ['name', 'uris'], true, a => spotify.plan(a)],
  ['create_playlist', 'Create the exact NEW private playlist from a reviewed plan. Ask the user to approve the name, account, tracks and order first. Single attempt; failures can leave a partial playlist and must be inspected. Never automatically retry.',
    { digest: string }, ['digest'], false, a => spotify.create(a.digest)],
];
const tools = definitions.map(([name, description, properties, required, readOnlyHint]) => ({ name, description,
  inputSchema: { type: 'object', properties, required, additionalProperties: false },
  annotations: { readOnlyHint, destructiveHint: false, idempotentHint: readOnlyHint, openWorldHint: true } }));

function debug(method, outcome) {
  if (process.env.MCP_DEBUG_LOG) appendFileSync(process.env.MCP_DEBUG_LOG, `${JSON.stringify({ time: new Date().toISOString(), method, outcome })}\n`);
}
async function handle(message) {
  const { id, method, params = {} } = message;
  if (id === undefined) return null;
  let result;
  switch (method) {
    case 'initialize': result = { protocolVersion: params.protocolVersion ?? '2025-11-25', capabilities: { tools: {}, resources: {} }, serverInfo: { name: 'spotify-playlist-mcp', version: '0.1.0' },
      instructions: 'Use search results as candidates, never automatic historical matches. Review plan_playlist with the user before create_playlist. Never return credentials or retry uncertain writes.' }; break;
    case 'ping': result = {}; break;
    case 'tools/list': result = { tools }; break;
    case 'resources/list': result = { resources: [] }; break;
    case 'prompts/list': result = { prompts: [] }; break;
    case 'resources/templates/list': result = { resourceTemplates: [] }; break;
    case 'tools/call': {
      const definition = definitions.find(d => d[0] === params.name);
      try {
        if (!definition) throw new Error('Unknown tool.');
        const args = params.arguments ?? {};
        if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Tool arguments must be an object.');
        const [, , properties, required, , run] = definition;
        if (Object.keys(args).some(k => !(k in properties)) || required.some(k => !(k in args))) throw new Error('Unknown or missing tool arguments.');
        for (const [key, value] of Object.entries(args)) {
          const schema = properties[key];
          if ((schema.type === 'string' && typeof value !== 'string') || (schema.type === 'array' && !Array.isArray(value)) ||
              (schema.type === 'integer' && (!Number.isInteger(value) || value < schema.minimum || (schema.maximum !== undefined && value > schema.maximum)))) throw new Error(`Invalid argument: ${key}`);
        }
        const data = await run(args);
        result = { structuredContent: data, content: [{ type: 'text', text: JSON.stringify(data) }] };
      } catch (error) { result = { isError: true, content: [{ type: 'text', text: error.message }] }; }
      break;
    }
    default: return { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } };
  }
  return { jsonrpc: '2.0', id, result };
}
function encode(payload, framed) {
  const body = Buffer.from(JSON.stringify(payload));
  return framed ? Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]) : Buffer.concat([body, Buffer.from('\n')]);
}
async function dispatch(text, framed) {
  let id = null;
  try {
    const message = JSON.parse(text);
    id = message.id ?? null;
    debug(message.method, 'received');
    const response = await handle(message);
    if (response) process.stdout.write(encode(response, framed));
    debug(message.method, response?.result?.isError ? 'tool_error' : 'finished');
  } catch (error) {
    process.stdout.write(encode({ jsonrpc: '2.0', id, error: { code: -32603, message: error instanceof SyntaxError ? 'Invalid JSON' : 'Internal server error' } }, framed));
  }
}

// Transport follows the Knowledge Library baseline; mode is captured per message across async calls.
let buffer = Buffer.alloc(0);
process.stdin.on('data', chunk => {
  buffer = Buffer.concat([buffer, chunk]);
  while (buffer.length) {
    if (buffer.toString('ascii', 0, Math.min(buffer.length, 15)).toLowerCase().startsWith('content-length:')) {
      const boundary = buffer.indexOf('\r\n\r\n');
      if (boundary < 0) return;
      const match = buffer.subarray(0, boundary).toString().match(/^Content-Length: (\d+)$/i);
      if (!match || Number(match[1]) > 2 * 1024 * 1024) { process.stderr.write('Invalid MCP frame.\n'); process.exit(1); }
      const end = boundary + 4 + Number(match[1]);
      if (buffer.length < end) return;
      const body = buffer.subarray(boundary + 4, end).toString();
      buffer = buffer.subarray(end);
      void dispatch(body, true);
    } else {
      const end = buffer.indexOf('\n');
      if (end < 0) return;
      const body = buffer.subarray(0, end).toString().trim();
      buffer = buffer.subarray(end + 1);
      if (body) void dispatch(body, false);
    }
  }
});
process.stdin.on('end', () => { if (auth.server) auth.server.close(); });
