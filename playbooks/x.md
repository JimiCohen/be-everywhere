# X

Voice: sharp, declarative, opinionated, built to start a conversation. No ragebait.
Cadence: 2 to 4 a day (Buffer says 3 to 4).

## Caption rules

| ID | Grade | Rule | Source |
|---|---|---|---|
| X-1 | HARD | 280 weighted characters on free accounts, 25,000 on Premium. Emoji count 2, any URL counts 23. The account's tier is stored on the connection. | X docs |
| X-2 | DEFAULT | Standalone post at 240 or under. | Doc B |
| X-3 | DEFAULT | Multi-step ideas become a thread whose first post stands alone. Premium accounts may use long form. | Doc B |
| X-4 | SOFT | Hashtags: 0 by default. Contested: X banned hashtags in ads (27 June 2025) and leadership discourages them, but X has published nothing on organic reach and some roundups still cite lifts. | Musk; Doc B |
| X-5 | HARD | Paid or promoted payloads: 0 hashtags. | X ads policy, 27 June 2025 |
| X-6 | SOFT | Links and reach. Contested: Bier and Musk said in July 2026 the link penalty ended over a year earlier; OpenTweet measured 1.05x for link posts; PPC Land estimated 94 % fewer views; Buffer found 0 % median engagement on free-account link posts. Default: value-first posts carry no link, ask posts may. | as named |
| X-7 | HARD | Link cost. A post with a URL bills about $0.200 against $0.015 for a plain post. A URL needs the owner's explicit yes on that variant. A link in a reply is assumed to bill at the link rate until verified in the developer console. | X pricing page; OpenTweet |
| X-8 | HARD | Never the same text on more than one connected X account. | X authenticity policy |
| X-9 | DEFAULT | Text-only is a first-class format here (3.56 % median engagement, ahead of images 3.40 %, video 2.96 %, links 2.25 %). | Buffer, 18.8M posts |

## Formats

- **Text**: preferred.
- **Images**: up to 20 (official docs, D-020; the research said 4). Never mixed with video or GIF.
- **Video**: 1 per post. Size: Doc A says 20 min / 8 GB, Doc B says 512 MB; verify.
- **Thread**: each post validated on its own; cost shown as the sum.

## Manual assist

Custom video thumbnails. Quote posts, likes and follows are not available to self-serve apps.

## Engine notes

Show the estimated cost on every X variant and a running monthly total. On HTTP 429 read `x-rate-limit-reset`; a usage-cap error stops and alerts the owner. 100 posts per 15 min per user and 10,000 per 24 h per app, as budgets in the profile.
