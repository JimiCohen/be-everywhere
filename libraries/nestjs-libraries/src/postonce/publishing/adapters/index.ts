import type { PublishAdapter } from '../adapter';
import { blueskyChecks } from './bluesky.checks';
import { instagramChecks } from './instagram.checks';
import { linkedinChecks } from './linkedin.checks';
import { mastodonChecks } from './mastodon.checks';
import { telegramChecks } from './telegram.checks';
import { tiktokChecks } from './tiktok.checks';
import { UpstreamPublishAdapter, type Http, type UpstreamGateway } from './upstream.adapter';
import { xChecks, type XReader } from './x.checks';

/**
 * The platforms PostOnce publishes to for real (PLAN rows 5 and 6). Every
 * other platform keeps the honest "cannot publish there yet" answer.
 */
export function livePublishAdapters(gateway: UpstreamGateway, http: Http, xReader: XReader): PublishAdapter[] {
  return [blueskyChecks(http), xChecks(xReader), linkedinChecks(), mastodonChecks(http), telegramChecks(), tiktokChecks(http), instagramChecks(http)].map(
    (checks) => new UpstreamPublishAdapter(checks, gateway),
  );
}
