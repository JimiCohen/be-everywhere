import { getProfile } from '../profiles';
import type { PlatformProfile } from '../profiles/profile.schema';
import { countText } from './count';
import { contentHash, findHashtags, findMentions, findUrls, normalizeText, removeHashtags, removeUrls } from './normalize';
import type { Change, Issue, MediaInfo, Severity, StrategyRule, ValidationContext, ValidationReport, VariantInput } from './types';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';

/**
 * Checks one platform variant against its profile (limits) and strategy (playbook rules).
 * Pure: no I/O, no model calls. Never truncates; every automatic change is returned in `changes` (AR-0.2).
 * Platform behaviour comes only from profile and strategy data, never from platform names here.
 */
export function validateVariant(input: VariantInput, ctx: ValidationContext): ValidationReport {
  const { variant, changes } = applyAutomaticChanges(input, ctx);
  const issues: Issue[] = [
    ...checkFormat(variant, ctx),
    ...checkText(variant, ctx),
    ...checkMedia(variant, ctx),
    ...checkStrategy(variant, ctx),
    ...checkVoice(variant, ctx),
  ];
  return { ok: !issues.some((i) => i.severity !== 'warn'), issues, changes, variant };
}

/** Price of publishing this variant, from the profile's pricing (some platforms bill more for a post with a link). */
export function estimatePostCostUsd(v: VariantInput, profile: PlatformProfile): number {
  const p = profile.pricingUsd;
  if (!p) return 0;
  const withUrl = allTexts(v).some((t) => findUrls(t).length > 0);
  const described = v.media.filter((m) => m.kind === 'image' && m.altText?.trim()).length;
  return ((withUrl ? p.postWithUrl?.value : undefined) ?? p.post?.value ?? 0) + described * (p.altText?.value ?? 0);
}

// ---------- helpers ----------

const allTexts = (v: VariantInput) => [v.caption, ...Object.values(v.fields)];

/** HARD always applies; DEFAULT unless the owner turned it off; SOFT when enabled or turned on. */
export function ruleActive(id: string, rule: StrategyRule | undefined, overrides?: Record<string, boolean>): boolean {
  if (!rule) return false;
  if (rule.grade === 'HARD') return true;
  const override = overrides?.[id];
  if (override !== undefined) return override;
  return rule.grade === 'DEFAULT' || rule.enabled === true;
}

const isActive = (id: string, rule: StrategyRule | undefined, ctx: ValidationContext) => ruleActive(id, rule, ctx.overrides);

const severityOf = (rule: StrategyRule): Severity => (rule.grade === 'HARD' ? 'block' : 'warn');

function activeRules(ctx: ValidationContext): [string, StrategyRule][] {
  return Object.entries(ctx.strategy).filter(([id, r]) => isActive(id, r, ctx));
}

/** Rule ID that owns a profile limit, e.g. IG-4 for the hashtag cap; falls back to "<prefix>-1". */
function limitRuleId(ctx: ValidationContext, limit: string): string {
  const found = Object.entries(ctx.strategy).find(([, r]) => r.limit === limit);
  return found ? found[0] : `${ctx.rulePrefix}-1`;
}

const aspect = (m: MediaInfo) => m.width / m.height;
/** Profile lists may use wildcards such as "video/*". */
const mimeAccepted = (accepted: string[], mime: string) =>
  accepted.some((a) => a === mime || (a.endsWith('/*') && mime.startsWith(a.slice(0, -1))));
/** how far an item's ratio may be from the first one's: whole pixels cannot hit a ratio exactly */
const SAME_SHAPE = 0.01;
export const EPS = 0.001;

// ---------- automatic changes ----------

function applyAutomaticChanges(input: VariantInput, ctx: ValidationContext) {
  const v: VariantInput = { ...input, fields: { ...input.fields }, media: [...input.media], options: { ...input.options } };
  const changes: Change[] = [];

  if (ctx.profile.caption.newlinesPreserved?.value === false && /\n/.test(v.caption)) {
    v.caption = v.caption.replace(/[ \t]*\n+[ \t]*/g, ' ');
    changes.push({
      ruleId: limitRuleId(ctx, 'newlines'),
      field: 'caption',
      description: 'Line breaks replaced with spaces: this platform does not keep them.',
    });
  }

  for (const [id, rule] of activeRules(ctx)) {
    if (rule.stripOtherHashtags && !v.options.captionOnly) {
      const tags = findHashtags(v.caption);
      if (tags.length) {
        v.caption = removeHashtags(v.caption);
        changes.push({
          ruleId: id,
          field: 'caption',
          description: `Hashtags removed (${tags.map((t) => '#' + t).join(', ')}). This platform takes one topic tag instead.`,
        });
      }
    }

    if (typeof rule.moveLinksToField === 'string' && !v.options.captionOnly && !(typeof rule.unlessOption === 'string' && v.options[rule.unlessOption])) {
      const urls = findUrls(v.caption);
      const rest = removeUrls(v.caption, urls);
      if (urls.length && rest.trim()) {
        const field = rule.moveLinksToField;
        v.caption = rest;
        v.fields[field] = [v.fields[field], ...urls].filter(Boolean).join('\n');
        changes.push({ ruleId: id, field, description: `Link moved from the caption to ${field.replace('_', ' ')}.` });
      }
    }

    if (typeof rule.requireField === 'string' && rule.appendQuery && v.fields[rule.requireField]) {
      const field = rule.requireField;
      try {
        const url = new URL(v.fields[field]);
        const added: string[] = [];
        for (const [k, val] of Object.entries(rule.appendQuery as Record<string, string>)) {
          if (!url.searchParams.has(k)) {
            url.searchParams.set(k, val);
            added.push(`${k}=${val}`);
          }
        }
        if (added.length) {
          v.fields[field] = url.toString();
          changes.push({ ruleId: id, field, description: `Tracking added to the link: ${added.join('&')}.` });
        }
      } catch {
        // an invalid URL is reported by checkStrategy
      }
    }
  }
  return { variant: v, changes };
}

// ---------- limits from the profile ----------

function checkFormat(v: VariantInput, ctx: ValidationContext): Issue[] {
  const fmt = ctx.profile.formats[v.format];
  const id = `${ctx.rulePrefix}-F-${v.format}`;
  if (!fmt) return [{ ruleId: id, severity: 'block', message: `${ctx.profile.displayName} has no ${v.format} format.` }];
  const out: Issue[] = [];
  const n = v.media.length;
  if (fmt.minItems && n < fmt.minItems.value)
    out.push({ ruleId: id, severity: 'block', message: `Needs at least ${fmt.minItems.value} media items, has ${n}.` });
  if (fmt.maxItems && n > fmt.maxItems.value)
    out.push({ ruleId: id, severity: 'block', message: `Takes at most ${fmt.maxItems.value} media items, has ${n}.` });
  const accountTypes = v.options.accountTypes ?? (v.options.accountType ? [v.options.accountType] : []);
  if (fmt.accountTypes && !accountTypes.length)
    out.push({ ruleId: id, severity: 'confirm', message: `${v.format} needs a ${fmt.accountTypes.value.join(' or ')} account; the account type is not known yet.` });
  else if (fmt.accountTypes && !accountTypes.every((t) => fmt.accountTypes!.value.includes(t)))
    out.push({ ruleId: id, severity: 'block', message: `${v.format} needs a ${fmt.accountTypes.value.join(' or ')} account.` });
  if (ctx.profile.mixImagesAndVideo?.value === false && v.media.some((m) => m.kind === 'image') && v.media.some((m) => m.kind === 'video'))
    out.push({ ruleId: `${ctx.rulePrefix}-F-mix`, severity: 'block', message: 'Photos and video cannot be mixed in one post here.' });
  if (n > 1 && v.media.some((m) => fmt.images?.aloneMimeTypes?.value.includes(m.mime as never)))
    out.push({ ruleId: `${ctx.rulePrefix}-F-mix`, severity: 'block', message: `${ctx.profile.displayName} takes a GIF only by itself. Post it without the other files, or leave it out.` });
  return out;
}

function checkText(v: VariantInput, ctx: ValidationContext): Issue[] {
  const { profile } = ctx;
  const out: Issue[] = [];
  const lengthId = `${ctx.rulePrefix}-1`;
  const fields: [string, string, PlatformProfile['caption']][] = [
    ['caption', v.caption, profile.caption],
    ...Object.entries(v.options.captionOnly ? {} : profile.fields).map(([name, def]) => [name, v.fields[name] ?? '', def] as [string, string, PlatformProfile['caption']]),
  ];
  for (const [name, text, def] of fields) {
    if (def.required?.value && !text.trim()) {
      out.push({ ruleId: lengthId, severity: 'block', field: name, message: `${name} is required.` });
      continue;
    }
    if (def.maxLength) {
      const len = countText(text, def.counting.value);
      if (len > def.maxLength.value)
        out.push({
          ruleId: lengthId,
          severity: 'block',
          field: name,
          message: `${name} is ${len} of ${def.maxLength.value} (${def.counting.value}). Shorten it; nothing is cut automatically.`,
        });
    }
    if (def.maxBytes) {
      const bytes = countText(text, 'utf8-bytes');
      if (bytes > def.maxBytes.value)
        out.push({ ruleId: lengthId, severity: 'block', field: name, message: `${name} is ${bytes} of ${def.maxBytes.value} bytes.` });
    }
    const refused = def.forbidden?.value.filter((c) => text.includes(c)) ?? [];
    if (refused.length)
      out.push({ ruleId: lengthId, severity: 'block', field: name, message: `${profile.displayName} does not take ${refused.join(' or ')} in the ${name}.` });
  }

  const tags = findHashtags(v.caption);
  if (profile.hashtags.max && tags.length > profile.hashtags.max.value)
    out.push({
      ruleId: limitRuleId(ctx, 'hashtags'),
      severity: 'block',
      field: 'caption',
      message: `${tags.length} hashtags; ${profile.displayName} allows ${profile.hashtags.max.value}.`,
    });
  if (profile.hashtags.maxLength) {
    const long = tags.filter((t) => countText(t, 'graphemes') > profile.hashtags.maxLength!.value);
    if (long.length) out.push({ ruleId: limitRuleId(ctx, 'hashtags'), severity: 'block', field: 'caption', message: `Hashtag too long: #${long[0]}.` });
  }
  if (profile.mentions.max) {
    const m = findMentions(v.caption).length;
    if (m > profile.mentions.max.value)
      out.push({ ruleId: lengthId, severity: 'block', field: 'caption', message: `${m} mentions; at most ${profile.mentions.max.value}.` });
  }
  return out;
}

function checkMedia(v: VariantInput, ctx: ValidationContext): Issue[] {
  const fmt = ctx.profile.formats[v.format];
  if (!fmt) return [];
  const id = `${ctx.rulePrefix}-F-${v.format}`;
  const out: Issue[] = [];
  const block = (i: number, message: string) => out.push({ ruleId: id, severity: 'block', field: `media[${i}]`, message });

  v.media.forEach((m, i) => {
    const missing = [
      !(m.width > 0 && m.height > 0) && 'dimensions',
      m.kind === 'video' && m.durationSec === undefined && 'duration',
      m.kind === 'video' && fmt.video?.videoCodecs && !m.videoCodec && 'video codec',
      m.kind === 'video' && fmt.video?.audioCodecs && !m.audioCodec && 'audio codec',
      m.kind === 'video' && (fmt.video?.minFps || fmt.video?.maxFps) && !m.fps && 'frame rate',
    ].filter(Boolean);
    if (missing.length) {
      block(i, `Not probed: ${missing.join(', ')} unknown, so the limits cannot be checked.`);
      return;
    }
    const ar = aspect(m);
    if (i && fmt.sameAspect?.value && Math.abs(ar / aspect(v.media[0]) - 1) > SAME_SHAPE)
      block(i, `Item ${i + 1} has another shape than the first one, and ${ctx.profile.displayName} would cut it to that shape. Make its version again.`);
    if (m.kind === 'image' && fmt.images) {
      const r = fmt.images;
      if (!mimeAccepted(r.mimeTypes.value, m.mime)) block(i, `${m.mime} is not accepted; use ${r.mimeTypes.value.join(', ')}.`);
      if (r.maxBytes && m.bytes > r.maxBytes.value) block(i, `Image is ${m.bytes} bytes; limit ${r.maxBytes.value}.`);
      if (r.aspectMin && ar < r.aspectMin.value - EPS) block(i, `Image ratio ${ar.toFixed(3)} is taller than ${r.aspectMin.value}.`);
      if (r.aspectMax && ar > r.aspectMax.value + EPS) block(i, `Image ratio ${ar.toFixed(3)} is wider than ${r.aspectMax.value}.`);
      if (r.maxPixels && m.width * m.height > r.maxPixels.value) block(i, `Image has more than ${r.maxPixels.value} pixels.`);
      if (r.minWidth && m.width < r.minWidth.value) block(i, `Image is ${m.width}px wide; minimum ${r.minWidth.value}.`);
      if (r.maxWidth && m.width > r.maxWidth.value) block(i, `Image is ${m.width}px wide; maximum ${r.maxWidth.value}.`);
      const described = m.altText?.trim().length ?? 0;
      if (r.altTextMaxLength && described > r.altTextMaxLength.value) block(i, `The description of this picture has ${described} characters; ${ctx.profile.displayName} allows ${r.altTextMaxLength.value}.`);
    }
    if (m.kind === 'video' && fmt.video) {
      const r = fmt.video;
      if (r.noAltText?.value && m.altText?.trim())
        out.push({ ruleId: id, severity: 'warn', field: `media[${i}]`, message: `The description of this video is not sent to ${ctx.profile.displayName}. If it matters there, put it in the text.` });
      const d = m.durationSec!;
      if (!mimeAccepted(r.containers.value, m.mime)) block(i, `${m.mime} is not accepted; use ${r.containers.value.join(', ')}.`);
      if (r.maxBytes && m.bytes > r.maxBytes.value) block(i, `Video is ${m.bytes} bytes; limit ${r.maxBytes.value}.`);
      if (r.minDurationSec && d < r.minDurationSec.value) block(i, `Video is ${d}s; minimum ${r.minDurationSec.value}s.`);
      if (r.maxDurationSec && d > r.maxDurationSec.value)
        block(i, `Video is ${d}s; maximum ${r.maxDurationSec.value}s. Choose a cut or a split; nothing is trimmed automatically.`);
      if (r.aspectMin && ar < r.aspectMin.value - EPS) block(i, `Video ratio ${ar.toFixed(3)} is taller than ${r.aspectMin.value}.`);
      if (r.aspectMax && ar > r.aspectMax.value + EPS) block(i, `Video ratio ${ar.toFixed(3)} is wider than ${r.aspectMax.value}.`);
      if (r.minWidth && m.width < r.minWidth.value) block(i, `Video is ${m.width}px wide; minimum ${r.minWidth.value}.`);
      if (r.maxWidth && m.width > r.maxWidth.value) block(i, `Video is ${m.width}px wide; maximum ${r.maxWidth.value}.`);
      if (r.minFps && m.fps! < r.minFps.value) block(i, `Video is ${m.fps} fps; minimum ${r.minFps.value}.`);
      if (r.maxPixels && m.width * m.height > r.maxPixels.value) block(i, `Video has more than ${r.maxPixels.value} pixels in a frame.`);
      if (r.maxFps && m.fps! > r.maxFps.value) block(i, `Video is ${m.fps} fps; maximum ${r.maxFps.value}.`);
      if (r.videoCodecs && !r.videoCodecs.value.includes(m.videoCodec as never)) block(i, `Video codec ${m.videoCodec} is not accepted.`);
      if (r.audioCodecs && !r.audioCodecs.value.includes(m.audioCodec as never)) block(i, `Audio codec ${m.audioCodec} is not accepted.`);
    }
  });
  return out;
}

// ---------- playbook rules from strategy.json ----------

function checkStrategy(v: VariantInput, ctx: ValidationContext): Issue[] {
  const out: Issue[] = [];
  const caption = v.caption;
  const texts = allTexts(v);
  const tags = findHashtags(caption);
  const urls = texts.flatMap(findUrls);
  const add = (ruleId: string, severity: Severity, message: string, field?: string) => out.push({ ruleId, severity, message, field });

  for (const [id, r] of activeRules(ctx)) {
    const sev = severityOf(r);

    if (typeof r.minSharedHashtags === 'number') {
      const own = new Set(tags.map((t) => t.toLowerCase()));
      for (const s of ctx.siblings) {
        if (normalizeText(s.caption) === normalizeText(caption)) {
          add(id, sev, `Same caption as the ${getProfile(s.platform)?.displayName ?? s.platform} version. Each platform gets its own.`, 'caption');
          continue;
        }
        const theirs = new Set(findHashtags(s.caption).map((t) => t.toLowerCase()));
        const shared = [...own].filter((t) => theirs.has(t));
        if (shared.length >= r.minSharedHashtags)
          add(id, sev, `${shared.length} hashtags copied from the ${getProfile(s.platform)?.displayName ?? s.platform} version (${shared.map((t) => '#' + t).join(' ')}).`, 'caption');
      }
    }

    if (r.blockWatermark && v.media.some((m) => m.watermarkDetected))
      add(id, sev, "Another app's watermark was found. Upload the clean original.");

    if (Array.isArray(r.linkInBioPatterns) && !r.linkInBioAllowed) {
      const hit = (r.linkInBioPatterns as string[]).find((p) => texts.some((t) => new RegExp(p, 'i').test(t)));
      if (hit) add(id, sev, `"Link in bio" style wording does not fit ${ctx.profile.displayName}.`, 'caption');
    }
    if (Array.isArray(r.linkInBioPatterns)) {
      const mentions = findMentions(caption);
      const known = ctx.knownHandles;
      if (mentions.length && !known)
        add(id, 'confirm', `Check that ${mentions.map((h) => '@' + h).join(', ')} exist on ${ctx.profile.displayName}; the handle map is not loaded.`, 'caption');
      const unknown = known ? mentions.filter((h) => !known.has(h.toLowerCase()) && !known.has(h)) : [];
      if (unknown.length) add(id, sev, `@${unknown[0]} is not a known account on ${ctx.profile.displayName}.`, 'caption');
    }

    if (r.blockRecentDuplicate && ctx.recentHashes.has(contentHash(v)))
      add(id, sev, 'This account already published the same text and media recently.');

    if (r.valueFirstNoLink && v.intent === 'value_first' && urls.length)
      add(id, sev, 'Value-first posts carry no link by default.', 'caption');

    if (r.foldCheck) {
      const { foldChars, foldLines } = ctx.profile.caption;
      const lines = caption.split('\n');
      if (foldChars && countText(lines[0], ctx.profile.caption.counting.value) > foldChars.value)
        add(id, sev, `The first line runs past the ${foldChars.value}-character fold, so the hook is cut on phones.`, 'caption');
      if (foldLines && /\n\s*\n\s*\n/.test(lines.slice(0, foldLines.value + 1).join('\n')))
        add(id, sev, `Blank lines use up the ${foldLines.value}-line fold.`, 'caption');
    }

    if (typeof r.idealMax === 'number' && countText(caption, ctx.profile.caption.counting.value) > r.idealMax)
      add(id, 'warn', `Longer than the ${r.idealMax} that performs best.`, 'caption');

    if (typeof r.maxHashtags === 'number' && tags.length > r.maxHashtags)
      add(id, sev, `${tags.length} hashtags; the playbook suggests ${r.maxHashtags} at most.`, 'caption');

    if (typeof r.paidAdMaxHashtags === 'number' && v.options.paid && tags.length > r.paidAdMaxHashtags)
      add(id, 'block', 'Paid posts cannot carry hashtags.', 'caption');

    if (r.linkFee && urls.length && !v.options.linkFeeApproved) {
      const price = ctx.profile.pricingUsd?.postWithUrl?.value;
      const plain = ctx.profile.pricingUsd?.post?.value;
      if (price !== undefined)
        add(id, 'confirm', `A link makes this post cost $${price.toFixed(2)} instead of $${(plain ?? 0).toFixed(3)}. Approve the link or remove it.`);
    }

    if (typeof r.maxMentions === 'number') {
      const m = findMentions(caption).length;
      if (m > r.maxMentions) add(id, sev, `${m} mentions; at most ${r.maxMentions} suggested.`, 'caption');
    }

    if (Array.isArray(r.patterns) && (r.patterns as string[]).some((p) => new RegExp(p, 'im').test(caption)))
      add(id, sev, 'Reads as engagement bait.', 'caption');

    if (Array.isArray(r.banned)) {
      const banned = tags.filter((t) => (r.banned as string[]).includes(t.toLowerCase()));
      if (banned.length) add(id, sev, `Generic hashtags: ${banned.map((t) => '#' + t).join(', ')}.`, 'caption');
    }

    if (v.options.captionOnly && typeof r.moveLinksToField === 'string' && !(typeof r.unlessOption === 'string' && v.options[r.unlessOption]) && urls.length)
      add(id, 'warn', `The link stays in the text: ${BRAND.name} cannot put it in a first comment yet. Posts with a link in the text may reach fewer people.`, 'caption');

    if (r.noUrl && findUrls(caption).length) add(id, sev, 'Links in the caption are not clickable here.', 'caption');

    if (r.requireAltText && v.media.some((m) => m.kind === 'image' && !m.altText?.trim()))
      add(id, sev, 'An image has no alt text.');

    if (typeof r.tagField === 'string' && v.fields[r.tagField]) {
      const tag = v.fields[r.tagField];
      const max = ctx.profile.hashtags.maxLength?.value;
      if (/\s/.test(tag) || (max !== undefined && countText(tag, 'graphemes') > max))
        add(id, 'block', `Topic tag must have no spaces${max !== undefined ? ` and at most ${max} characters` : ''}.`, r.tagField);
    }

    if (typeof r.maxSecondsWithoutClearedAudio === 'number') {
      // a rule about one format holds for every video the platform would class as that format, whatever it was sent as
      const only = typeof r.onlyAs === 'string' ? ctx.profile.formats[r.onlyAs as VariantInput['format']]?.video : undefined;
      const inScope = (m: MediaInfo) => m.width / m.height <= (only?.aspectMax?.value ?? Infinity) && (m.durationSec ?? 0) <= (only?.maxDurationSec?.value ?? Infinity);
      const long = v.media.find((m) => m.kind === 'video' && (m.durationSec ?? 0) > (r.maxSecondsWithoutClearedAudio as number) && !m.audioCleared && inScope(m));
      if (long)
        add(id, 'confirm', `Over ${r.maxSecondsWithoutClearedAudio}s: confirm the audio is yours or royalty-free. A claim blocks it worldwide.`);
    }

    if (typeof r.keywordWithinFirstWords === 'number' && typeof r.field === 'string' && v.options.primaryKeyword) {
      const head = (v.fields[r.field] ?? '').toLowerCase().split(/\s+/).slice(0, r.keywordWithinFirstWords).join(' ');
      if (!head.includes(v.options.primaryKeyword.toLowerCase()))
        add(id, sev, `Put "${v.options.primaryKeyword}" in the first ${r.keywordWithinFirstWords} words of the ${r.field}.`, r.field);
    }

    if (typeof r.requireField === 'string') {
      const val = v.fields[r.requireField] ?? '';
      if (!val.trim()) add(id, sev, `${r.requireField} is required.`, r.requireField);
      else if (r.appendQuery && !/^https?:\/\//.test(val)) add(id, sev, `${r.requireField} must be a web address.`, r.requireField);
    }

    if (r.descriptiveFileName) {
      const bad = v.media.find((m) => m.fileName && /^(img|dsc|dscn|pxl|photo|image|vid|video|screenshot)[-_ ]?\d/i.test(m.fileName));
      if (bad) add(id, sev, `Rename ${bad.fileName} to describe the image in words.`);
    }

    if (typeof r.aspect === 'number') {
      const tol = typeof r.tolerance === 'number' ? r.tolerance : 0;
      if (v.media.some((m) => m.kind === 'image' && Math.abs(aspect(m) - (r.aspect as number)) > tol))
        add(id, sev, `Images perform best at ratio ${r.aspect}.`);
    }
  }
  return out;
}

// ---------- the owner's voice rules (AR-8.6) ----------

function checkVoice(v: VariantInput, ctx: ValidationContext): Issue[] {
  const out: Issue[] = [];
  const entries: [string, string][] = [['caption', v.caption], ...Object.entries(v.fields)];
  for (const [field, text] of entries) {
    for (const c of ctx.voice.bannedChars)
      if (text.includes(c.char)) out.push({ ruleId: 'AR-8.6', severity: 'block', field, message: `Contains an ${c.name}.` });
    for (const p of ctx.voice.bannedPhrases)
      if (text.toLowerCase().includes(p.phrase.toLowerCase()))
        out.push({
          ruleId: 'AR-8.6',
          severity: 'block',
          field,
          message: p.replacement ? `Say "${p.replacement}", not "${p.phrase}".` : `"${p.phrase}" is not allowed.`,
        });
  }
  return out;
}
