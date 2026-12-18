# Jazz History research guide

## Prompt for the next agent

> Continue Nathan’s chronological Jazz History listening series in C:\Projects\spotify. Read jazz-history/RESEARCH.md and the current catalog and volume orders. Research Volume 4 from scratch, starting immediately after December 13, 1932. Check the remainder of December before moving into 1933. Propose a natural musical endpoint. Aim for about 100 recordings and expand when the music warrants it. Apply the editorial weights below, verify the historical performances, then find playable Spotify transfers. Do a second pass for missing classics, period hits and overlooked scenes before presenting the draft. Save a sourced listening guide and exact proposed Spotify order, flag uncertain matches and explain omissions. Show me the proposed sequence, year counts, duration and cutoff for review. Keep the existing playlists intact and wait for my approval before writing to Spotify. After approval, verify every position and update the catalog, guides, Excel workbook and JSON export.

## December cutoffs

When the last selected session falls on **December 16–31**, review the rest of that year in both passes. Include all qualifying performances through December 31 in that volume, even if it grows past the target size. Begin the next search January 1. December 15 itself leaves the usual musical cutoff in place. Keep the actual recording dates and session order. Check uncertain dates and sessions spanning New Year individually. A year can close without a December 31 recording.

Use the historical guide, including gaps, to set the years. Title playlists **Jazz History Vol. NN — YYYY** or **Jazz History Vol. NN — YYYY–YYYY**. Keep thematic headings in the book and listening notes.

### Year-end reconciliation from the Volume 20 snapshot

Run `node jazz-history/year-end.mjs` for the offline audit or supply a volume number for its proposed order with original guide positions. Match by recording ID. Keep the supplied research files and Spotify verification snapshots as the baseline until reconciliation.

| Move to the end of | From | Recordings in order | Revised source volume years |
|---|---|---|---|
| 04 | 05 | Dec 24, 1935 · Frank Froeba, “The Music Goes ’Round and Around” (keep the January version in 05) | 1936–1938 |
| 09 | 10 | Dec 31, 1944 · Sarah Vaughan, “Signing Off,” “Interlude,” “East of the Sun” | 1945 |
| 12 | 13 | Dec 31, 1947 · “Bama Lama-Lam,” “Spooky Boogie” (both gaps, no track move) | 1948–1949 |
| 14 | 15 | Dec 30, 1950 · “Cool Kid,” “Sixty Minute Man” | 1951 |
| 20 | 21 | Dec 31, 1956 · “The Blues Train” (reuse the saved match from 21) | 1957 |
| 21 | 22 | Dec 31, 1957 · “Seventy-Six Trombones” | 1958 |
| 22 | 23 | Dec 30, 1958 · “Nine-Eight,” “Mary Don’t You Weep (Parts 1 and 2),” “Alone Together” | 1959 |

On December 18, 2026 the ten affected playlists through Volume 20 were verified in place, including their year titles and full URI orders. The two 1947 gaps moved only in the catalog. Use the [current index](README.md) for corrected guides. The original 01–20 export remains the input for the offline audit. Volumes 21–24 use the revised orders of 105, 114, 104 and 113 entries. Volume 25 begins January 1, 1961.

## Where Volume 4 begins

The first three volumes contain 105, 107 and 122 entries. Volume 3 closes with Bennie Moten’s **Prince of Wails**, recorded December 13, 1932. Review December 14–31 first. One lead from the [second pass](volume-03/second-pass.md) is Don Redman’s **Doin’ the New Low-Down** on December 29. Check matrices B-12810 and B-12811 separately. Decide whether the contrasting performances justify both. Earlier unresolved recordings remain candidates for their own volumes.

For later handoffs, replace the starting point in the prompt with the last selected session in [volumes.json](volumes.json) and [catalog.json](catalog.json). Use the last volume’s order, since new catalog entries may have been appended out of sequence.

## Choose the music

Build a history someone will enjoy hearing in order. Use the following weights to resolve close calls. A numerical score for every record is unnecessary.

| Consideration | Weight | Question |
|---|---:|---|
| Listening pleasure | 35% | Would someone want to hear this again? What will catch their ear? |
| Historical significance | 25% | Which change in improvisation, arrangement, rhythm, instrumentation or singing can the listener hear? |
| Popularity and enduring appeal | 25% | Was this performance a period hit, or did the song become a standard? Distinguish those claims. |
| Representation and context | 15% | Which musicians, regional scenes, audiences or exchanges would otherwise disappear? |

1. **Build an independent chronology.** Start from recording sessions, musicians and repertoire. Use existing playlists for a later comparison. Check leaders, sidemen, arrangers, singers, women instrumentalists, territory bands, blues, dance orchestras and relevant international scenes. Distinguish the band’s home base from the studio location.
2. **Identify the performance.** Start with [Brian Rust’s Jazz and Ragtime Records](https://mainspringpress.org/wp-content/uploads/2026/01/RUST_JRR-6.pdf) for this period. Cross-check against artist discographies, label records, reissue notes and [Library of Congress essays](https://www.loc.gov/programs/national-recording-preservation-board/recording-registry/descriptions-and-essays/). Record the historical artist, song, session date, label, issue or matrix, take when known, and a direct source link. Retain approximate dates and explain conflicts. Never invent a day to sort a partial date.
3. **Choose interpretations deliberately.** Keep another version when it reveals a change the listener can follow. Compare Carmichael’s Stardust in Volume 2 with Isham Jones’s ballad treatment and Armstrong’s phrasing in Volume 3. Give each selection a short, specific listening cue. Separate documented facts from listening suggestions.
4. **Match Spotify after research.** Search title variants, aliases and compilation credits. Compare the artist, personnel, issue, running time and reissue context. A compilation date cannot establish the recording date. Check for later remakes, excerpts and wrong takes. Record the exact URI, Spotify title, artists, album, duration, ISRC and availability. Treat a repeated URI as the same selection and a shared ISRC as a reason to investigate. Say when the audio or take remains unverified.
5. **Sequence by session date.** Keep multi-part sides together and use matrix order within a session when supported. Count performances, Spotify tracks and local-only entries separately when they differ. Preserve missing performances as documented gaps. Never silently substitute a later remake.
6. **Challenge the first draft.** Count selections and distinct dates by year. Investigate thinning final years, overrepresented leaders, missing tunes, influential recordings and period hits. Recheck overlooked regions and compare repeated titles against earlier volumes. Avoid annual quotas. Volume 3 grew from 105 to 122 after this review. Explain the cutoff and preserve leads for the next volume.

## Save, review and verify

### Before contacting Spotify

- Keep stable recording IDs in the draft and workbook. When the research identifies a specific transfer, include the optional fields `spotifyTrackId` or `spotifyTrackUrl`, `spotifyAlbumId` or `spotifyAlbumUrl`, and `isrc` in the draft JSON and alongside the corresponding workbook row. Use `spotifyTrackIds` in sequence for a split recording. For an album link that still needs review, record the album field alone. Add a shared `releaseKey` when several entries need the same release and the historical issue text does not already group them.
- Run `node jazz-history/estimate-spotify.mjs <draft.json> [another-draft.json …]` for an offline estimate across volumes and style playlists. In Codex, call `estimate_recording_requests` with the same recording rows to include fresh candidate pages from the account's local cache. It returns saved selections by recording ID, conflicts, candidate leads, and the first-pass request counts. Use the reconciled orders for volumes affected by a year-end move.
- Start with the returned album IDs and offsets. For releases without an album ID, run one seed search per group. Once a search identifies the right album, add its ID to the associated rows and rerun the estimate before searching for individual tracks. Compare release, take, credits and timing for the suggested candidates. Supply `excludeUris` for rejected candidates and `spotifyQuery` if a different spelling or credit is worth trying.
- Save historically reviewed track selections by recording ID in the volume's `spotify-matching.json` entries or verified catalog. The estimator reads these existing files as the durable index, preserving the order of split transfers and surfacing disagreements. Keep raw pages in the temporary local cache. Playability still needs a fresh account check through the playlist preview.
- Run `node jazz-history/estimate-spotify.mjs --benchmark` if the December 18 Volume 21–26 replay files are available under `.local/year-end/`. It walks the volumes in sequence and compares earlier candidate pages with the eventual previewed track IDs. Its first-pass counts are estimates. Alternate editions, gaps and release groups that fail to resolve can require follow-up calls.

### Publishing and readback

- Follow the [project README](README.md), [listening guide](volume-03/listening.md) and [Spotify order](volume-03/spotify-order.md). Keep stable recording IDs, references and historical details in the catalog. Store the ordered IDs in the volume definition. Keep unselected candidates and reasons separate. Use the source audit only when an actual source snapshot exists.
- From the project root, run `node jazz-history/catalog.mjs --find "Stardust"` to check prior treatments. Once volume 04 is defined, `node jazz-history/catalog.mjs 04` prints its guide and `node jazz-history/catalog.mjs 04 --spotify` prints the Spotify payload. Run `node --test jazz-history/catalog.test.mjs` after updating the volume-specific checks.
- Preview the exact order through Spotify MCP’s `plan_playlist`. Confirm account **nathan_rooney**, title, visibility, gaps and track order with Nathan. After approval, create once, read the playlist back and compare every URI in order. Inspect an uncertain result before any further write. Nathan can handle the Jazz History folder move manually.
- Refresh the series exports using [the JSON snapshot](Jazz-History-01-03.json) and [Excel workbook](Jazz-History-01-03.xlsx) as examples. The local scripts in `.local/jazz-export-122` were written for three volumes and the Volume 3 insertions. Do not rerun them unchanged for Volume 4. Preserve Volume 1’s two local MP3 positions and count Rhapsody in Blue once. Reconcile the new totals, links and order against the catalog and live playlist.
