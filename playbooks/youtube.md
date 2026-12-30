# YouTube

## Shorts

Voice: high energy, story driven, searchable, loops cleanly.
Cadence: 1 to 5 a week, plus one long video a week.

| ID | Grade | Rule | Source |
|---|---|---|---|
| YT-1 | HARD | Title 100 characters. Description 5,000 UTF-8 bytes. Tags 500 characters in total. | Data API v3 |
| YT-2 | DEFAULT | Title and description are written for YouTube search, never copied from the Instagram caption. Keywords in the first 150 characters; about 157 show. | Ritchie, Galloway; Doc B |
| YT-3 | DEFAULT | 3 to 5 topical hashtags at the end of the description. | Doc B |
| YT-4 | HARD | Links in a Shorts description are not clickable. Calls to action point to the channel, a related long video or a spoken domain. | YouTube |
| YT-5 | HARD | 9:16 or 1:1 and 180 s or less is classed as a Short. | YouTube, 15 Oct 2024 |
| YT-6 | HARD | Over 60 s with audio not marked owned or royalty-free: warn and block until the owner confirms. A copyright claim on a Short over 60 s blocks it worldwide. | YouTube; Doc B |
| YT-7 | DEFAULT | Clean original export only. Re-uploads lose reach since 1 Oct 2026. | Ritchie |
| YT-8 | SOFT | Length. Contested: Ritchie says there is no ideal length, Galloway cites 50 to 60 s. No default length is forced. | as named |
| YT-9 | HARD | The person writes the title and chooses who can see the video and whether it is made for kids, for every video. Nothing is chosen for them: without an audience YouTube makes a video public. | YouTube Required Minimum Functionality, read 2026-12-30 |

Manual assist: custom Shorts thumbnail or cover frame, licensed library music, related-video link, Community posts. The owner is prompted to set these in Studio.

## Standard video

Not covered by the research. Hard limits come from the Data API: same title, description and tag limits, resumable upload. Strategy rules start as SOFT and are written with the adapter.

## Engine notes

Unverified API projects are not restricted to private uploads (official docs, D-020; the research said they were). Uploads are metered per project per day: 100 a day in a separate upload bucket plus the 10,000-unit pool, both reset at midnight Pacific and shared by every user of the app. Tell project quota errors apart from per-channel caps in the message shown to the owner.
