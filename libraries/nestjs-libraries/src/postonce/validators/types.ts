import type { FormatId, PlatformProfile } from '../profiles/profile.schema';

/** block = cannot be scheduled; confirm = needs the owner's explicit yes on this variant; warn = shown, does not block. */
export type Severity = 'block' | 'confirm' | 'warn';

export interface Issue {
  /** requirement or playbook rule ID, e.g. "BS-1", "AR-8.6", "IG-F-image" */
  ruleId: string;
  severity: Severity;
  message: string;
  field?: string;
}

/** An automatic change made before validation. Always shown to the owner (AR-0.2). */
export interface Change {
  ruleId: string;
  field: string;
  description: string;
}

export interface ValidationReport {
  ok: boolean;
  issues: Issue[];
  changes: Change[];
  /** the variant after automatic changes */
  variant: VariantInput;
}

export interface MediaInfo {
  kind: 'image' | 'video';
  mime: string;
  bytes: number;
  width: number;
  height: number;
  durationSec?: number;
  fps?: number;
  videoCodec?: string;
  audioCodec?: string;
  altText?: string;
  fileName?: string;
  /** owner confirmed the audio is owned or royalty-free */
  audioCleared?: boolean;
  /** set by the media engine when another app's watermark is detected */
  watermarkDetected?: boolean;
}

export type Intent = 'value_first' | 'ask';

export interface VariantInput {
  platform: string;
  format: FormatId;
  caption: string;
  /** platform-specific text fields: title, description, tags, first_comment, alt_text, link */
  fields: Record<string, string>;
  media: MediaInfo[];
  intent?: Intent;
  /**
   * Generic flags strategy rules read by name (e.g. `unlessOption: "pageVerified"`).
   * Platform-specific values belong in `fields`, never here.
   */
  options: {
    /** paid or promoted placement */
    paid?: boolean;
    /** owner approved this variant's per-post link price */
    linkFeeApproved?: boolean;
    primaryKeyword?: string;
    /** only the caption is sent: nothing can move to a first comment or a field of its own */
    captionOnly?: boolean;
    accountType?: string;
    /** the connection leaves open which of these it is */
    accountTypes?: readonly string[];
    [flag: string]: string | boolean | readonly string[] | undefined;
  };
}

export interface VoiceRules {
  bannedChars: { char: string; name: string }[];
  bannedPhrases: { phrase: string; replacement?: string }[];
}

/** Strategy rule settings from strategy.json, keyed by rule ID. */
export type StrategyRule = { grade: 'HARD' | 'DEFAULT' | 'SOFT'; enabled?: boolean } & Record<string, unknown>;
export type PlatformStrategy = Record<string, StrategyRule>;

export interface ValidationContext {
  profile: PlatformProfile;
  /** prefix for limit rule IDs, e.g. "X" gives X-1, X-F-image */
  rulePrefix: string;
  strategy: PlatformStrategy;
  voice: VoiceRules;
  /** owner overrides for DEFAULT and SOFT rules: ruleId -> on/off. HARD rules ignore this. */
  overrides?: Record<string, boolean>;
  /** captions of the other platforms' variants of the same post (ALL-1); empty when there are none */
  siblings: { platform: string; caption: string }[];
  /** content hashes this account published recently (ALL-5); empty when there are none */
  recentHashes: Set<string>;
  /**
   * Handles known to resolve on this platform, without @ (ALL-3).
   * null = the handle map is not loaded: mentions then need the owner's confirmation instead of passing.
   */
  knownHandles: Set<string> | null;
}
