# Threads

Voice: casual, founder-like, conversational. Relaxed casing is fine. No press-release tone, no "like if you agree".
Cadence: 1 to 3 a day.

## Caption rules

| ID | Grade | Rule | Source |
|---|---|---|---|
| TH-1 | HARD | 500 characters, each emoji counted as its UTF-8 byte length (counting unit `emoji-bytes`). | Threads API |
| TH-2 | DEFAULT | 280 to 400 characters in one tight paragraph. Everything shows, no fold. | Doc B |
| TH-3 | HARD | One topic tag at most, no spaces, 50 characters. Other hashtags are removed and the explanation lists them (AR-0.2). | Meta |
| TH-4 | HARD | At most 5 unique links. | Threads API |
| TH-5 | SOFT | Value-first posts carry no link. Link posts perform worst on Threads. | Buffer |
| TH-6 | DEFAULT | Long ideas split into a thread at sentence boundaries, 25 posts at most. Every reply counts against the daily cap. | Doc B |
| TH-7 | HARD | 250 posts through apps in a rolling 24 hours. Read live before scheduling; Check warns, and does not block, when they are used up: the post may be for a later day. | Threads API |

## Formats

- **Text**: one-step publish.
- **Images**: up to 20, JPEG or PNG, 8 MB each, 4:5 recommended. Carousel: Doc A says 2 to 20, Doc B 2 to 10; verify. Doc A says Threads works without a linked Instagram account since Sep 2025, Doc B says a linked IG account is required; verify.
- **Video**: one, up to 5 min and 1 GB, MP4 or MOV. Video leads engagement (5.55 % median, Buffer).

## Manual assist

Posting into a Threads Community, polls, GIFs. Prompt the owner to engage in Communities by hand.

## Engine notes

Media needs a container and a short wait before publish. Read the cap from `threads_publishing_limit` (reported as 250 posts per rolling 24 h). Tokens last 60 days and refresh.
