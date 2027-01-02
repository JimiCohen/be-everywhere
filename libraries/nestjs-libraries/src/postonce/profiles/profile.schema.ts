import { z } from 'zod';

/**
 * Platform profiles: every limit, price and rule PostOnce enforces lives in a
 * JSON file next to this schema, never in code (docs/DECISIONS.md D-006).
 * Each value carries where it came from and when it was checked.
 */

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD');

/** official = read on the platform's own docs; secondary = only third-party sources found; research = copied from research/ and not yet checked. */
export const SourceStatus = z.enum(['official', 'secondary', 'research']);

export const sourced = <T extends z.ZodTypeAny>(value: T) =>
  z
    .object({
      value,
      source: z.string().url(),
      verified: isoDate,
      status: SourceStatus,
      note: z.string().optional(),
    })
    .strict();

export const CountUnit = z.enum([
  'x-weighted', // twitter-text weighted length, URLs fixed length
  'graphemes', // Intl.Segmenter grapheme clusters
  'utf16', // JavaScript string length
  'utf8-bytes',
  'codepoints',
  'emoji-bytes', // 1 per grapheme, except emoji which count their UTF-8 bytes (Threads)
]);
export type CountUnit = z.infer<typeof CountUnit>;

const num = sourced(z.number().nonnegative());
const bool = sourced(z.boolean());
const strList = sourced(z.array(z.string()).min(1));
/** MIME types such as "video/mp4"; "video/*" is allowed. */
const mimeList = sourced(z.array(z.string().regex(/^[a-z]+\/([a-z0-9.+-]+|\*)$/, 'MIME type, e.g. video/mp4')).min(1));
/** ffprobe codec_name values, so probe output compares directly. */
const codecList = sourced(z.array(z.enum(['h264', 'hevc', 'vp8', 'vp9', 'av1', 'aac', 'mp3', 'opus'])).min(1));

const TextField = z
  .object({
    counting: sourced(CountUnit),
    maxLength: num.optional(),
    maxBytes: num.optional(),
    /** characters the platform refuses anywhere in the text */
    forbidden: sourced(z.array(z.string().min(1)).min(1)).optional(),
    /** characters visible before "more" on mobile, if the platform truncates */
    foldChars: num.optional(),
    foldLines: num.optional(),
    newlinesPreserved: bool.optional(),
    required: bool.optional(),
  })
  .strict();

const ImageRules = z
  .object({
    mimeTypes: mimeList,
    maxBytes: num.optional(),
    /** width / height */
    aspectMin: num.optional(),
    aspectMax: num.optional(),
    maxPixels: num.optional(),
    minWidth: num.optional(),
    maxWidth: num.optional(),
    recommendedWidth: num.optional(),
    recommendedHeight: num.optional(),
    altTextMaxLength: num.optional(),
    /** a file of these types is the only one in its post */
    aloneMimeTypes: mimeList.optional(),
  })
  .strict();

const VideoRules = z
  .object({
    containers: mimeList,
    videoCodecs: codecList.optional(),
    audioCodecs: codecList.optional(),
    maxBytes: num.optional(),
    minDurationSec: num.optional(),
    maxDurationSec: num.optional(),
    aspectMin: num.optional(),
    aspectMax: num.optional(),
    minWidth: num.optional(),
    maxWidth: num.optional(),
    /** width times height of a frame */
    maxPixels: num.optional(),
    minFps: num.optional(),
    maxFps: num.optional(),
    minAudioKbps: num.optional(),
    /** a description of the video is not sent, so the person is told */
    noAltText: bool.optional(),
    recommendedWidth: num.optional(),
    recommendedHeight: num.optional(),
  })
  .strict();

/** Fractions of the frame (0..1) the platform UI covers. */
const SafeZone = z
  .object({ top: z.number(), bottom: z.number(), left: z.number(), right: z.number() })
  .strict();

export const FormatId = z.enum([
  'text',
  'image',
  'carousel',
  'video',
  'reel',
  'story',
  'short',
  'document',
  'pin',
  'video_pin',
  'thread',
  'photo_post',
]);
export type FormatId = z.infer<typeof FormatId>;

const Format = z
  .object({
    kind: z.enum(['text', 'images', 'video']),
    minItems: num.optional(),
    maxItems: num.optional(),
    /** documents: most pages a file may have */
    maxPages: num.optional(),
    images: ImageRules.optional(),
    video: VideoRules.optional(),
    safeZone: sourced(SafeZone).optional(),
    /** account types allowed, e.g. ["business"] for Instagram Stories */
    accountTypes: strList.optional(),
    /** the platform crops every item to the shape of the first one */
    sameAspect: bool.optional(),
    captionSupported: bool.optional(),
  })
  .strict();

const RateLimit = z
  .object({
    id: z.string(),
    limit: num,
    windowSec: z.number().positive(),
    scope: z.enum(['user', 'account', 'app', 'project', 'ip']),
    /** when set, read the live value from this endpoint instead of trusting `limit` */
    liveEndpoint: z.string().optional(),
  })
  .strict();

export const PlatformProfile = z
  .object({
    /** matches the Postiz provider identifier */
    platform: z.string(),
    displayName: z.string(),
    profileVersion: z.number().int().positive(),
    docs: z
      .array(z.object({ url: z.string().url(), title: z.string(), read: isoDate }).strict())
      .min(1),
    caption: TextField,
    /** extra text fields such as title, description, tags, first_comment */
    fields: z.record(TextField).default({}),
    hashtags: z.object({ max: num.optional(), maxLength: num.optional() }).strict().default({}),
    mentions: z.object({ max: num.optional() }).strict().default({}),
    /** other accounts that can be invited to share one post */
    collaborators: z.object({ max: num }).strict().optional(),
    links: z
      .object({ max: num.optional(), clickableInCaption: bool.optional() })
      .strict()
      .default({}),
    mixImagesAndVideo: bool.optional(),
    formats: z.record(FormatId, Format),
    rateLimits: z.array(RateLimit).default([]),
    pricingUsd: z
      .object({
        post: num.optional(),
        postWithUrl: num.optional(),
        /** each picture that gets a description */
        altText: num.optional(),
        read: num.optional(),
        ownedRead: num.optional(),
      })
      .strict()
      .optional(),
    tokens: z
      .object({
        accessTtlSec: num.optional(),
        refreshable: bool,
        refreshTtlSec: num.optional(),
        /** refresh when this share of the access token's life has passed (AR-3.7: day 45 of 60 = 0.75) */
        refreshAtFraction: sourced(z.number().gt(0).lt(1)).optional(),
        /** refresh at least this often, whatever the expiry (AR-3.7: Pinterest weekly) */
        refreshEverySec: num.optional(),
        /** non-refreshable tokens: alert this long before expiry (AR-3.3: 14 d, 7 d, 48 h) */
        expiryAlertsSec: sourced(z.array(z.number().positive()).min(1)).optional(),
      })
      .strict(),
    gates: z
      .object({
        review: sourced(z.string()),
        /** what happens to posts before review passes, e.g. "private only" */
        beforeApproval: sourced(z.string()).optional(),
        /** the same for the person who posts, in a few plain words, only while it holds: taken out once the platform approves our app (D-202) */
        seenBy: sourced(z.string().max(48)).optional(),
      })
      .strict(),
  })
  .strict();

export type PlatformProfile = z.infer<typeof PlatformProfile>;
export type Sourced<T> = { value: T; source: string; verified: string; status: z.infer<typeof SourceStatus>; note?: string };
