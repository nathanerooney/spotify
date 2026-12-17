# Spotify playlist MCP

Local conversational Spotify tools for Codex. Node 24+, no package installation or client secret required.

## Connect your account

1. Open https://developer.spotify.com/dashboard and create an app, e.g. **Personal Playlist Manager**, with Web API access.
2. Register exactly `http://127.0.0.1:3000/callback` as a redirect URI.
3. Copy the **Client ID**. Never paste the client secret, access token or refresh token into chat.
4. Add the following MCP server in Codex Settings (replace the Client ID). This repository does not change your global Codex configuration automatically.

```toml
[mcp_servers.spotify]
command = "node"
args = ["C:/Projects/spotify/src/server.mjs"]

[mcp_servers.spotify.env]
SPOTIFY_CLIENT_ID = "YOUR_32_CHARACTER_CLIENT_ID"
```

5. Reconnect/restart the MCP client as needed for it to discover the server.
6. Ask Codex to run `begin_login`. Open the returned Spotify authorization URL yourself, check the app and permissions, and authorize it. The URL expires after five minutes.
7. Ask Codex to run `current_account` to verify the account through Spotify.

Spotify currently requires Premium for the owner of a Personal tier app. If the dashboard or API rejects the app, report the actual error; do not substitute another account or provider.

Credentials are encrypted using Windows DPAPI for the current Windows user, stored at `.local/credentials.dpapi`, and refreshed locally. The MCP tools never return tokens. DPAPI is user-bound, not portable across machines, and does not protect against software already running as your Windows user. Login binds only to 127.0.0.1:3000. If the port is occupied, stop the conflicting listener or change and register the redirect URI deliberately; the server does not silently choose a different port.

Requested scopes: `playlist-read-private` and `playlist-modify-private`. Public playlist modification, playback, email and listening-history access are not requested.

## Conversation workflow

- “Check which Spotify account is connected.”
- “List my playlists.” (50 per page; continue using `nextOffset`.)
- “Search for King Oliver's Dipper Mouth Blues and show the candidates.”
- For several entries from the same release, use the album ID from a search result or Spotify link with `get_album_tracks`. Compare the page against all relevant rows before starting individual searches. Use `isrc:`, `track:`, `artist:` or `album:` in `search_tracks` for unresolved entries where the research provides those details.
- Select exact track URIs after reviewing artist, album, duration and recording evidence.
- For Jazz History, resume from the volume's saved matches, recording evidence and order. Carry forward already selected URIs and search only for unresolved rows. Preview still checks the account and any track whose playability entry is missing or stale.
- “Plan a new private playlist named … using these tracks in this exact order.”
- Review the account, name, tracks and order. Explicitly approve creation.
- `create_playlist` consumes the plan digest and reads back the resulting playlist to verify its exact URI sequence.

Search returns candidates, not verified historical matches. Spotify album release dates often describe reissues, not original sessions. Original dates, matrix numbers and takes require independent discographic research. The application never automatically chooses the top search result, substitutes tracks, generates business data or sorts by album release date. Supply the desired chronology as the URI order. Duplicates are preserved deliberately.

Plans expire after 30 minutes and are held in memory; restarting the MCP server discards them. Plans contain 1–1000 explicitly selected tracks. Additions use batches of at most 100. There is no atomic Spotify transaction: a failed write can leave an empty or partially filled playlist. Errors report a known playlist ID and acknowledged additions when available. Do not retry or make a replacement plan until the account has been inspected. An uncertain initial create request can leave a playlist whose ID was not returned; inspect the library by name before retrying.

This initial implementation creates new private playlists. Editing, replacing or deleting existing playlists, background scheduled refresh, spreadsheet import and automatic historical recording identification are outside this slice.

## Persistent catalog cache

Each successful search or album track-list page is cached locally for 24 hours. For searches, the query, limit and offset must match. For album pages, use the same album ID and offset. A recent complete, playable track from search or batch validation can satisfy a playlist preview lookup for 15 minutes. Repeating a cached search does not extend that shorter window. Older cached search results may lack album IDs and disc positions. A fresh login starts a separate cache scope. Routine token refresh preserves it.

The server keeps up to 1,500 entries in `.local/spotify-catalog-v1.json`. The file contains readable catalog metadata and hashed lookup keys. Expired entries are ignored and removed on the next catalog update. To clear it, stop the server and remove only that file. A separate `.retry` file preserves Spotify’s deadline and 429 reason across restarts, including compatibility with older numeric deadlines. Live Web API requests wait for the cooldown to clear. Cached pages are available during the cooldown without a token refresh. Both files stay out of Git.

Account checks, playlist reads and writes always require Spotify. Preview deduplicates cache misses into batches of up to 100 track IDs and restores the supplied order, including intentional repeats. A bulk request still uses one Personal quota unit per ID. Playlist readback uses pages of up to 100 and checks the exact URI sequence against the approved plan. Plans and approvals stay in memory.

`request_diagnostics` reports live requests and cache hits by endpoint since this server process started, plus the last cooldown and its reason. A track cache hit counts one unique selected ID served from cache. The counters make no Spotify requests and contain no query text, track IDs or credentials.

## Tools

| Tool | Purpose |
| --- | --- |
| `connection_status` | Local authorization/configuration status, without credentials |
| `begin_login` | Return a PKCE login URL; no automatic browser launch |
| `current_account` | Verify account identity against Spotify |
| `search_tracks` | Find catalog candidates, up to 10 per page |
| `get_album_tracks` | Read one release's tracks, up to 50 per page |
| `request_diagnostics` | Inspect request counts and the stored cooldown locally |
| `list_playlists` | Read a page of the account's playlists |
| `get_playlist` | Read all playlist items with a stable snapshot check |
| `plan_playlist` | Resolve selected URIs and preview ordered creation |
| `create_playlist` | Execute one reviewed creation attempt, then read back |

## Validation

```powershell
npm run check
npm test
npm run smoke
```

Checks do not produce dist, coverage or snapshot files. Tests use explicit in-memory Spotify and token fixtures, with no live account access. The login test uses the loopback port briefly; the DPAPI test encrypts/decrypts a test-only value without writing a credential file. The transport smoke test proves initialize, initialized notification, ping, tools/list, resources/list, prompts/list and resources/templates/list over framed and line-delimited stdio. `npm test` also discovers that smoke script.

Optional `MCP_DEBUG_LOG` must name a workspace-local file in an existing directory. Logging is off by default and contains method names/outcomes only, never request arguments, authorization codes or tokens. Stdout is reserved for MCP.

Passing these checks is source and local test evidence only. Live acceptance requires developer-app setup, user authorization, successful current-account/search/playlist reads, approval of a bounded test playlist, creation against Spotify and exact readback. No live Spotify changes have been made during implementation.

## Official references

- Personal access and prerequisites: https://developer.spotify.com/personal/documentation/web-api/concepts/access-tiers
- PKCE: https://developer.spotify.com/personal/documentation/web-api/concepts/authorization-code-pkce-flow
- Redirects: https://developer.spotify.com/personal/documentation/web-api/concepts/redirect_uri
- Create playlist: https://developer.spotify.com/personal/documentation/web-api/reference/create-playlist
- Add items: https://developer.spotify.com/personal/documentation/web-api/reference/add-items-to-playlist
- Get items: https://developer.spotify.com/personal/documentation/web-api/reference/get-playlists-items
- Get several tracks: https://developer.spotify.com/personal/documentation/web-api/reference/get-several-tracks
- Get album tracks: https://developer.spotify.com/personal/documentation/web-api/reference/get-an-albums-tracks
- Quotas and rate limits: https://developer.spotify.com/personal/documentation/web-api/concepts/rate-limits-personal
