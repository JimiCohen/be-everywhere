# TikTok

Voice: raw, peer to peer, answers a search. Lo-fi beats polished.
Cadence: 2 to 5 a week (Buffer); Doc B matrix says 3 to 5. TikTok's own guide says 1 to 4 a day.

## Caption rules

| ID | Grade | Rule | Source |
|---|---|---|---|
| TT-1 | HARD | 2,200 UTF-16 units for video, 4,000 for photo posts. | Content Posting API |
| TT-2 | HARD | No newlines in the payload. The API cannot keep paragraph breaks, so collapse them to single spaces and say so in the explanation (AR-0.2). Contested: the official docs imply line breaks are accepted (D-020). Stays HARD until one live test post shows they render. | Doc B; TikTok Content Posting API |
| TT-3 | DEFAULT | About one line shows over the video. Long-tail search phrase and hook inside the first 150 characters. Preview shows one line. | Doc B |
| TT-4 | DEFAULT | 1 to 5 specific niche hashtags (+5 % views, +9 to 10 % interactions). Never #fyp, #viral, #foryou. | Metricool |
| TT-5 | SOFT | A question in the caption lifted comments 26 %. Only when the source content supports a real question. | Metricool |
| TT-6 | DEFAULT | No URL in the caption. Links are not clickable. | Doc B |

## Formats

| Format | Rules | Source |
|---|---|---|
| Video | HARD: MP4, MOV or WebM, 4 GB, chunked above 64 MB. DEFAULT: 9:16 1080×1920, 15 to 30 s for tips, hard cut at 0.0 s, text above the bottom 15 % and clear of the right-hand buttons. Titles and subtitles must be burned in because the API adds no overlays. Video gets 5x the reach of carousels. | Content Posting API; Metricool |
| Photo post | HARD: up to 35 images, JPEG or WebP only (PNG fails), 20 MB, pulled from a verified domain. | Content Posting API |

## Posting screen (audit requirement)

Built to TikTok's content sharing guidelines from day one: live `creator_info` query, creator nickname shown, privacy level with no default, comment, duet and stitch toggles off by default, commercial content disclosure with both checkboxes, music usage consent text. An unaudited app posts as `SELF_ONLY`; the Review card says so in plain words.

## Manual assist

Trending in-app sounds, TikTok Shop tags, Stories, custom covers on personal accounts, public posting before the audit passes.

## Engine notes

Budgets in the profile: about 6 init requests a minute per token, about 15 posts a day per creator, 5 users per 24 h for unaudited apps.
