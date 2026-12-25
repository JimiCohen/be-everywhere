# Pinterest

Voice: literal, descriptive, evergreen. A search query, not a pun. Seasonal content goes out 45 days early.
Cadence: from 1 a week up to many fresh Pins a day.

## Field rules

| ID | Grade | Rule | Source |
|---|---|---|---|
| PIN-1 | HARD | Title 100 characters. Description: Document A says 800, Document B says 500. Verify before coding. | API v5 |
| PIN-2 | DEFAULT | Title 60 to 80 characters with the main keyword in the first 3 words. | Doc B, 6-layer SEO |
| PIN-3 | DEFAULT | Description 200 to 400 characters, main keyword plus 2 to 3 related ones in sentence 1, soft call to action ("Save this for later"). | Doc B |
| PIN-4 | HARD | Every Pin has a board ID. | API v5 |
| PIN-5 | HARD | Every Pin has a destination URL. UTM parameters are appended (`utm_source=pinterest&utm_medium=organic&utm_campaign=...`). If the post has no link, the Review card asks for one; if none is given the target ends as skipped with the reason shown (AR-2.6), never dropped silently. | Doc B |
| PIN-6 | DEFAULT | 0 to 3 hashtags at the end, 5 at most. | Doc B |
| PIN-7 | DEFAULT | Alt text about 125 characters with the main keyword. | Doc B |
| PIN-8 | DEFAULT | File name is the keyword in kebab-case, never `IMG_1234.jpg`. | Doc B |

## Formats

- **Static Pin**: 2:3, 1000×1500. Size cap reported as 10 MB (Doc B) and 20 MB (Doc A); verify. On-image text readable by OCR, 40 % of the canvas at most.
- **Carousel**: 2 to 5 images.
- **Video Pin**: 9:16, 4 s to 5 min, three-step upload.

## Manual assist

Idea Pins, private boards.

## Engine notes

Trial access creates Pins only the creator can see; the Accounts screen says so until Standard access is approved. Access token 30 days, refresh token 60 days, refreshed weekly. Schedules more than 30 days out stay in our own queue.
