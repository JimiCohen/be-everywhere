# Bluesky

Voice: substantive, curious, peer to peer, no hype. Never reads like an ad or a growth thread.
Cadence: steady, 1 to 2 a day. The Following feed is chronological.

## Caption rules

| ID | Grade | Rule | Source |
|---|---|---|---|
| BS-1 | HARD | 300 graphemes and 3,000 UTF-8 bytes, both. Count with `Intl.Segmenter`, never string length. | AT Protocol |
| BS-2 | DEFAULT | Links are welcome. No algorithmic suppression. Ask posts put the link in post 1. | Doc B |
| BS-3 | HARD | Links, mentions and tags are rich-text facets with UTF-8 byte offsets. | AT Protocol |
| BS-4 | DEFAULT | 1 to 2 hashtags chosen to match custom feeds. Each 64 graphemes at most, with at least one letter. | Doc B |
| BS-5 | DEFAULT | Alt text on every image (prompted before publish; the owner can confirm none), up to 2,000 characters. It cannot be edited after posting. | AT Protocol; community norm |
| BS-6 | DEFAULT | Longer ideas split into a thread at sentence boundaries. Post 1 stands alone. | Doc B |

## Formats

- **Text**: second best format here (19.90 average interactions, Metricool).
- **Images**: research gives two figures, 4 per post (Doc A) and up to 10 (Doc B), and 1 MB (owner prompt) or 2 MB (both documents) each. Verify against the lexicon before coding.
- **Video**: one, up to 10 min and 300 MB (reported), uploaded to the video service and polled. Never mixed with images. Best format here (23.02 average interactions).
- **Link card**: we fetch the Open Graph data and upload the thumbnail ourselves.

## Manual assist

Polls, quote posts.

## Engine notes

No app review. Cache and refresh the session; never create a session per post. 5,000 write points an hour. Bluesky exposes no impressions: analytics must say "not provided".
