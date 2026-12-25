import type { PlatformProfile } from '../profiles/profile.schema';
import { rulePrefix, strategyFor } from '../profiles/strategy';
import { ownerVoiceSeed } from '../voice/owner.seed';
import type { MediaInfo, ValidationContext, VariantInput } from './types';

/** Sourced value for test profiles. Tests check logic, not real limits (real limits: profiles.test.ts). */
export const s = <T>(value: T) => ({
  value,
  source: 'https://example.com/test-fixture',
  verified: '2026-12-15',
  status: 'official' as const,
});

export function testProfile(platform: string, over: Partial<PlatformProfile> = {}): PlatformProfile {
  return {
    platform,
    displayName: platform,
    profileVersion: 1,
    docs: [{ url: 'https://example.com/test-fixture', title: 'fixture', read: '2026-12-15' }],
    caption: { counting: s('utf16' as const), maxLength: s(500) },
    fields: {},
    hashtags: {},
    mentions: {},
    links: {},
    formats: {
      text: { kind: 'text' },
      image: {
        kind: 'images',
        maxItems: s(4),
        images: { mimeTypes: s(['image/jpeg', 'image/png']), maxBytes: s(5_000_000) },
      },
      video: { kind: 'video', maxItems: s(1), video: { containers: s(['video/mp4']), maxDurationSec: s(600) } },
    },
    rateLimits: [],
    tokens: { refreshable: s(true) },
    gates: { review: s('none') },
    ...over,
  } as PlatformProfile;
}

export function ctxFor(profile: PlatformProfile, extra: Partial<ValidationContext> = {}): ValidationContext {
  return {
    profile,
    rulePrefix: rulePrefix(profile.platform),
    strategy: strategyFor(profile.platform),
    voice: ownerVoiceSeed,
    siblings: [],
    recentHashes: new Set(),
    knownHandles: null,
    ...extra,
  };
}

export function variant(platform: string, over: Partial<VariantInput> = {}): VariantInput {
  return { platform, format: 'text', caption: 'A plain caption.', fields: {}, media: [], options: {}, ...over };
}

export const jpeg = (over: Partial<MediaInfo> = {}): MediaInfo => ({
  kind: 'image',
  mime: 'image/jpeg',
  bytes: 500_000,
  width: 1080,
  height: 1350,
  altText: 'A person planting a tree',
  ...over,
});

export const mp4 = (over: Partial<MediaInfo> = {}): MediaInfo => ({
  kind: 'video',
  mime: 'video/mp4',
  bytes: 20_000_000,
  width: 1080,
  height: 1920,
  durationSec: 30,
  videoCodec: 'h264',
  audioCodec: 'aac',
  ...over,
});
