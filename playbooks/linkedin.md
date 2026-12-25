# LinkedIn

Voice: professional and human. First person, lessons and frameworks, one concrete scene. No corporate announcement clichés ("thrilled to announce").
Cadence: personal 2 to 5 a week, pages 1 a day (Buffer). Personal profiles outrank company pages (van der Blom).

## Caption rules (all formats)

| ID | Grade | Rule | Source |
|---|---|---|---|
| LI-1 | HARD | 3,000 characters. | LinkedIn Posts API |
| LI-2 | DEFAULT | Mobile fold is about 140 characters or 3 lines, whichever comes first. Blank lines count. Hook and tension sit above it. Preview shows this fold (about 210 on desktop). | Welsh; Doc B |
| LI-3 | DEFAULT | Line 4 pays off the hook at once. No slow backstory. | Welsh |
| LI-4 | DEFAULT | "I", "my" or "we" in line 1 when the source supports it (+19 % reactions). | Flypost, 116k posts, Oct 2026 |
| LI-5 | DEFAULT | Hashtags: 0 by default, 2 at most. 3 or more correlated with 7 % fewer reactions. | Flypost |
| LI-6 | SOFT | Length 700 to 1,200, stories 1,200 to 2,000. Contested: Flypost found no magic length, AuthoredUp favours 1,301 to 2,500, PersonaXpand 700 to 1,200. | as named |
| LI-7 | SOFT | Links: never a link-only share. If a link is needed, keep the post self-contained and put the URL at the very end. Link posts fell 11 to 13 % in Flypost data; late-2025 analyses say the penalty softened. | Flypost |
| LI-8 | DEFAULT | No engagement bait ("Agree?", "Comment YES"). Comment-for-resource fell 24 %. | Flypost |
| LI-9 | SOFT | Do not end on a generic question (7 % fewer reactions). | Flypost |
| LI-10 | DEFAULT | At most 5 mentions (warning, not an API limit). Mentions resolve through the handle map to LinkedIn URNs or plain text. | van der Blom; Posts API |
| LI-11 | DEFAULT | Line breaks mark beats, not every sentence. | Doc B |
| LI-12 | DEFAULT | Several images become a PDF document carousel: 5 to 10 pages, 1080 wide, 1080 or 1350 high, one picture per page in the owner's order, padded never cropped. Outside 5 to 10 pages it is a warning; the profile's page cap blocks. | Social Insider; van der Blom; Documents API |

## Formats

- **Text post**: rules above. Text-only is acceptable; a real photo lifts reactions 35 % (Flypost).
- **Single image**: authentic photo over stock. 4:5 (1080×1350) or 1:1.
- **Several images**: offer a PDF document carousel, 5 to 10 pages, 1080×1080 or 1080×1350, strong page 1, one idea per page (Social Insider 7.00 % page engagement; van der Blom warns loose carousels lose on completion). Built by the media engine (LI-12, AR-4.11) for the Documents API.
- **Video**: 30 to 90 s, 1:1 or 9:16, burned-in captions on by default (about 91 % watch muted, per marketing guides). The API accepts 3 s to 30 min (D-020).
- **Company page**: same rules, needs Community Management API approval.

## Manual assist

Articles, Events, co-authored posts, mentions of non EN-US profiles.

## Engine notes

Posts API publishes immediately, so all scheduling is ours. Pinned `Linkedin-Version` header in the profile with its sunset date. Member tokens last 60 days and are not refreshable outside partner access: alert at 14 d, 7 d, 48 h.
