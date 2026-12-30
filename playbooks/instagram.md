# Instagram

Voice: visual first, relatable. Test: would someone send this to a friend? Sends per reach is the top confirmed signal for reaching non-followers (Mosseri, Jan 2025). Comments are not in the top three.
Cadence: 3 to 5 feed posts a week, 1 to 3 Stories a day.

## Caption rules

| ID | Grade | Rule | Source |
|---|---|---|---|
| IG-1 | HARD | 2,200 characters. | Graph API |
| IG-2 | DEFAULT | About 125 characters show before "more". Hook and main search keyword go there. Preview shows this fold. | Doc B |
| IG-3 | DEFAULT | 80 to 150 characters for Reels and punchy visuals, or a structured mini-guide for saveable carousels. | Doc B |
| IG-4 | HARD | 5 hashtags at most. Kept HARD although the API reference still says 30: the stricter cap cannot cause a failed post (D-020). | Instagram, Dec 2025 (secondary) |
| IG-5 | DEFAULT | 3 to 5 specific tags for search only. No #love, #fyp, #instagood. Hashtags do not raise reach. | Mosseri |
| IG-6 | DEFAULT | No raw URL in a feed caption. Use a bio reference or a DM keyword call to action. "Link in bio" is allowed here and only here. | Doc B |
| IG-7 | DEFAULT | Alt text on every image. | Doc B (Instagram SEO) |
| IG-8 | SOFT | No claim of a "first 90 minutes" window or a fixed send multiplier. Instagram has confirmed neither. | Mosseri Q&A, 23 Oct 2026 |
| IG-9 | HARD | Collaborators: at most 3 usernames per post, on a feed picture, a Reel or a carousel, never on a Story. Each person gets an invitation; the post shows on their profile only after they accept. Offered by Meta only for accounts connected through Facebook Login. | IG User Media reference and overview, read 30 Dec 2026 |

## Formats

| Format | Rules | Source |
|---|---|---|
| Feed image | HARD: JPEG only, ratio between 4:5 and 1.91:1, 8 MB, exported at 1080×1350 by default. Never 3:4 through the API. DEFAULT: faces and text inside a centred 3:4 box so the profile grid crop is safe. Preview shows the grid crop. | Graph API; RecurPost |
| Carousel | HARD: 2 to 20 items, all at slide 1's ratio. | Graph API |
| Reel | HARD: 9:16, MP4, H.264 or HEVC with AAC, moov first, 3 s to 15 min accepted, 300 MB; 5 to 90 s for the Reels tab. DEFAULT: under 30 s, hook first, text clear of top 14 %, bottom 35 %, sides 6 %. Trial Reels supported through `trialParams`. | Graph API; Mosseri |
| Story | (Doc A: 60 s, 100 MB; Doc B: 3 s to 15 min; verify.) HARD: Business accounts only, not Creator. 60 s, 100 MB. No stickers. Any text is burned into the media. | Graph API |
| Text-only source | Instagram cannot take text alone. Render a quote card from the text (ALL-13), or skip. The Review card says which and why. | owner prompt |

## Manual assist

Story stickers (links, polls, countdowns, GIFs), Story Highlights, music on static carousels, Stories on Creator accounts, grid-exact 3:4 uploads, "also share to Facebook".

## Engine notes

Container, poll `status_code`, then publish; containers expire after 24 h. Read the cap from `content_publishing_limit` before dispatch (research reports both 50 and 100; never hardcode). Carousels count as one. Third-party scheduling does not hurt reach (Mosseri, Oct 2026).
