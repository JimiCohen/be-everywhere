# Playbooks

One file per platform, one section per format. Built from `research/platform-context-study.md` (Document B): the platform matrix, the platform sections, the native handoff matrix and the rule files.

How rules are graded:

- **HARD**: a platform or API limit. Enforced by a validator. The number itself lives in the platform profile (`profiles/`), with a source URL and a last-verified date. The value quoted here is what the research said and must be checked against official docs before the adapter is written.
- **DEFAULT**: evidence-backed strategy. The engine follows it unless the owner overrides.
- **SOFT**: contested evidence. A default the owner can switch per post or per account. The dispute is recorded next to the rule.

Every rule names its source. Rule IDs (`LI-3`, `X-5`) are what the "why this changed" explanation on each variant links to.

## Rules that apply to every platform

| ID | Grade | Rule | Source |
|---|---|---|---|
| ALL-1 | HARD | Never mirror the same caption, hashtag block, link placement or crop across platforms. One generation per platform. | Vaynerchuk, PAC/SOC |
| ALL-2 | HARD | Block competitor watermarks. Only clean master files go in. | Meta originality rules, TikTok guidelines Sept 2026 |
| ALL-3 | HARD | Block broken context: "link in bio" outside Instagram, handles from another platform, another platform's hashtag cluster. | Doc B, lazy cross-posting failure 2 |
| ALL-4 | HARD | Audio that does not transfer (in-app trending sounds) is flagged. Shorts over 60 s need cleared audio. | Doc B, failure 3 |
| ALL-5 | HARD | No duplicate of the same media or text on the same platform, and no identical text across several X accounts. | Doc B, failure 4; X authenticity policy |
| ALL-6 | DEFAULT | Each post is tagged value-first or ask. Link handling follows the tag: value-first posts carry no link by default. | Vaynerchuk jab/right hook, Clouse discovery vs bridge |
| ALL-7 | DEFAULT | Previews show the real fold for the platform. | Welsh; Doc B matrix |
| ALL-8 | DEFAULT | After a post is verified live, remind the owner to reply to comments: 60 min on LinkedIn and X, 6 h on Facebook, 24 h on Instagram. | Appleby; Doc B adapters rule 8 |
| ALL-9 | DEFAULT | Cadence is a mode, not a constant: "Sustainable" (Buffer and Sprout ranges) or "Volume testing" (Vaynerchuk). | Doc B strategic caveat on volume |
| ALL-10 | DEFAULT | Do not fire every platform at the same instant when per-platform times are enabled. One shared time stays the owner's default. | Doc B adapters rule 8; owner prompt wins |
| ALL-11 | DEFAULT | Short vertical video: flag openings with more than 0.5 s of black, a static logo or silence. | Kane, 3-second rule |
| ALL-12 | DEFAULT | Burned-in captions offered for muted feeds, inside the safe zone. | Hormozi; Doc B media rule 2 |
| ALL-13 | DEFAULT | A picture-only format given text only gets a quote card: the text exactly as written, never shortened; if it does not fit at a readable size the owner shortens it or skips. Card style lives in `strategy.json`. | Doc B media rule 1; owner prompt |
| ALL-14 | DEFAULT | Never crop on our own: pad with a blurred copy and offer a crop the owner approves, placed around the busiest part of the picture (no face detection yet). Offered when padding is needed or the format's playbook ratio differs (Reels, Stories, TikTok, Shorts: 9:16). | `.claude/rules/media-pipeline.md` |

## Formats and hard limits

Format tables and bullets are not numbered rules. Their numbers are the research's figures, not verified. In Phase 1 each becomes a profile entry with an ID of the form `<PLATFORM>-F-<n>` (for example `IG-F-1` for the feed image gate), verified against official docs. Document A's platform API table (section 3) is the checklist: every cell in it must end up either as a profile value or as a recorded "not applicable" with a reason. Rows the research does not cover still need a profile entry before an adapter uses them.

Numbers verified against official docs in Phase 1 are recorded in the profiles with source and date (D-020). Still open: TT-2 (line breaks, needs a live post) and the Instagram 5-hashtag cap (secondary sources only).

## Coverage

Covered by Document B: LinkedIn, X, Instagram, TikTok, Facebook, Threads, Bluesky, YouTube Shorts, Pinterest.

Not covered by either research document: YouTube standard video, Google Business Profile, Reddit, Mastodon, Telegram, and the web3 platforms Farcaster, Nostr and Lens (D-019). Their playbooks are written in the phase that builds their adapter, from official docs, and every strategy rule in them starts as SOFT. A playbook must exist before its adapter is merged.
