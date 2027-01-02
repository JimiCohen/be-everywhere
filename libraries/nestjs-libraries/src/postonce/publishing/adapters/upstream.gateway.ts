import { Injectable } from '@nestjs/common';
import type { Integration } from '@prisma/client';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { IntegrationManager } from '@gitroom/nestjs-libraries/integrations/integration.manager';
import { RefreshIntegrationService } from '@gitroom/nestjs-libraries/integrations/refresh.integration.service';
import type { PendingCheckResponse } from '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface';
import { RefreshToken } from '@gitroom/nestjs-libraries/integrations/social.abstract';
import { getSsrfSafeDispatcher } from '@gitroom/nestjs-libraries/dtos/webhooks/ssrf.safe.dispatcher';
import type { ChannelRef, PublishRequest } from '../adapter';
import { PublishingRepository } from '../publishing.repository';
import { timer } from '@gitroom/helpers/utils/timer';
import { NothingSent, StillPreparing, UploadTooSlow, type AccountRef, type Http, type PublishSource, type UpstreamGateway } from './upstream.adapter';

/** Ours, not a platform limit: no publishing call starts later than this, because the publish activity ends after 9 minutes and the claim after 10. */
const PREPARE_LIMIT_MS = 7 * 60_000;
/** The same for an upload that goes on in pieces. The provider sends for 4 minutes at a time: this leaves room for a second round before the activity ends. */
const RESUME_LIMIT_MS = 4.5 * 60_000;
/** Pictures are ready in seconds, a video takes minutes. */
const waitMs = (asked: number) => (asked < 6 ? 5_000 : 30_000);
/** After an unclear answer to the publishing call: how often the platform is asked whether the post is out, and how far apart. */
const RECHECKS = 3;
const RECHECK_MS = 10_000;

const accountOf = (i: Integration): AccountRef => ({ internalId: i.internalId, profile: i.profile ?? null, token: i.token });

/**
 * Nest wiring (D-056): connects the tested adapter to upstream services. It
 * loads the post and the decrypted integration by ID (AR-8.7), maps media the
 * way upstream's post activity does, and calls the provider once. A
 * rejected token is refreshed once and the call repeated, as upstream does:
 * the platform refused it, so nothing was posted.
 */
@Injectable()
export class UpstreamGatewayService implements UpstreamGateway {
  constructor(
    private _publishing: PublishingRepository,
    private _integrations: IntegrationService,
    private _manager: IntegrationManager,
    private _posts: PostsService,
    private _refresh: RefreshIntegrationService,
  ) {}

  async source(req: PublishRequest): Promise<PublishSource> {
    const row = await this._publishing.publishSource(req.organizationId, req.targetId);
    if (!row) throw new Error('publish target not found');
    return {
      postId: row.post.id,
      content: row.post.content,
      image: row.post.image,
      settings: row.post.settings,
      deleted: !!row.post.deletedAt,
      // from scheduling, not from the latest call: a retry must still find the post an earlier call made (D-073)
      since: row.createdAt,
    };
  }

  private async integration(channel: ChannelRef): Promise<Integration> {
    const integration = await this._integrations.getIntegrationById(channel.organizationId, channel.integrationId);
    if (!integration || integration.deletedAt) {
      // a forgotten channel comes back as a new one, which this post does not belong to
      const forgotten = !!integration && !!this._manager.getSocialIntegration(integration.providerIdentifier)?.forgetRemoved;
      throw Object.assign(new Error(`This channel was removed. ${forgotten ? 'Skip this post, connect the channel again and schedule a new post.' : 'Connect it again, then retry.'}`), { type: 'bad_body' });
    }
    return integration;
  }

  async account(channel: ChannelRef) {
    return accountOf(await this.integration(channel));
  }

  private async refreshed(integration: Integration, cause: string): Promise<Integration | null> {
    const refreshed = await this._refresh.refresh(integration, cause).catch(() => false as const);
    if (!refreshed || !refreshed.accessToken) return null;
    return { ...integration, token: refreshed.accessToken, refreshToken: refreshed.refreshToken || integration.refreshToken };
  }

  async renew(channel: ChannelRef) {
    const i = await this.refreshed(await this.integration(channel), '');
    return i && accountOf(i);
  }

  private async prepare(req: PublishRequest, source: PublishSource, message: string) {
    const integration = await this.integration(req);
    if (integration.disabled) {
      throw Object.assign(new Error('This channel is turned off. Turn it on, then retry.'), { type: 'bad_body' });
    }
    const provider = this._manager.getSocialIntegration(integration.providerIdentifier);
    const media = await this._posts.updateMedia(source.postId, JSON.parse(source.image || '[]'), provider.convertToJPEG || false);
    const details = [{ id: source.postId, message, settings: JSON.parse(source.settings || '{}'), media }];
    return { integration, provider, details };
  }

  /** Runs `call`; a token the platform refuses is refreshed once and the call repeated. Returns the integration that worked. */
  private async withToken<T>(integration: Integration, call: (i: Integration) => Promise<T>): Promise<{ res: T; integration: Integration }> {
    try {
      return { res: await call(integration), integration };
    } catch (e) {
      if (!(e instanceof RefreshToken)) throw e;
      const refreshed = await this.refreshed(integration, e.message || '');
      if (!refreshed) throw e;
      return { res: await call(refreshed), integration: refreshed };
    }
  }

  async post(req: PublishRequest, source: PublishSource, message: string, pending = false) {
    const { integration, provider, details } = await this.prepare(req, source, message);
    if (pending && !provider.postPending) throw new Error('this provider cannot hand a post over');
    const call = (i: Integration) => (pending ? provider.postPending!(i.internalId, i.token, details, i) : provider.post(i.internalId, i.token, details, i));

    const { res } = await this.withToken(integration, call);
    const first = res?.[0];
    return { postId: first?.postId ? String(first.postId) : '', releaseURL: first?.releaseURL ?? '', pendingData: first?.pendingData };
  }

  /**
   * Upstream's own three steps, driven here so that it is known which of them failed: `postPending` prepares the post,
   * `checkPostStatus` says when it is ready, `finalizePost` publishes it, or answers `pending` when it only prepared more
   * (a carousel). Runs under one claim: a post is never left half made for another worker to finish.
   */
  async postInSteps(req: PublishRequest, source: PublishSource, message: string, steps: Parameters<UpstreamGateway['postInSteps']>[3]) {
    const started = Date.now();
    // counted as well as the clock, so that the limit holds when the waits do not take real time (tests)
    let waited = 0;
    const wait = async (ms: number) => {
      await timer(ms);
      waited += ms;
    };
    const done = (r: { postId: string; releaseURL: string }) => ({ postId: r.postId ? String(r.postId) : '', releaseURL: r.releaseURL });

    let account: Integration;
    let provider;
    let pendingData: unknown;
    try {
      const prepared = await this.prepare(req, source, message);
      provider = prepared.provider;
      if (!provider.postPending || !provider.checkPostStatus || !provider.finalizePost) throw new Error('this provider cannot prepare a post');
      const first = await this.withToken(prepared.integration, (i) => provider.postPending!(i.internalId, i.token, prepared.details, i));
      account = first.integration;
      pendingData = first.res[0]?.pendingData;
    } catch (e) {
      throw new NothingSent(e);
    }

    const limit = steps.resumes ? RESUME_LIMIT_MS : PREPARE_LIMIT_MS;
    // the claim is announced once, for all pieces of one upload, and for a provider that stopped before the call and goes again;
    // both limits end well before the claim does
    let announced = false;
    // a publishing call was made and the platform has not said since that the post is still incomplete
    let unclear = false;
    for (let asked = 0; ; asked++) {
      let state;
      try {
        const { res, integration } = await this.withToken(account, (i) => provider.checkPostStatus!(i.token, pendingData, i));
        state = res;
        account = integration;
        // an upload that still misses bytes has made nothing; one that is past publishing has made the post
        if (steps.resumes && state.status === 'ready') unclear = !steps.publishes(state.pendingData);
        if (state.status !== 'completed' && Math.max(waited, Date.now() - started) > limit) {
          // only an upload known to be incomplete may be called too slow: that failure says nothing was posted
          if (unclear) throw new Error('the platform did not say what became of the post');
          throw steps.resumes ? new UploadTooSlow() : new StillPreparing();
        }
      } catch (e) {
        throw unclear ? e : new NothingSent(e);
      }
      if (state.status === 'completed') return done(state);
      pendingData = state.pendingData;
      if (state.status === 'ready') {
        const publishes = steps.publishes(pendingData);
        if (publishes && !announced && !(await steps.sending())) {
          const gone = new Error('the claim is gone');
          throw unclear ? gone : new NothingSent(gone);
        }
        announced ||= publishes;
        unclear ||= publishes;
        try {
          ({ res: state, integration: account } = await this.withToken(account, (i) => provider.finalizePost!(i.token, pendingData, i)));
        } catch (e) {
          if (!publishes) throw unclear ? e : new NothingSent(e);
          if (steps.resumes) {
            // a broken line or a pause: the next round asks how far it is
            if (!(e as { type?: string } | null)?.type) {
              await wait(waitMs(asked));
              continue;
            }
            // a refused piece: nothing was made when the upload still misses bytes
            const now = await provider.checkPostStatus!(account.token, pendingData, account).catch(() => null);
            if (now?.status === 'completed') return done(now);
            throw now?.status === 'ready' && steps.publishes(now.pendingData) ? new NothingSent(e) : e;
          }
          const out = await this.publishedAfterAll(() => provider.checkPostStatus!(account.token, pendingData, account));
          if (!out) throw e;
          return done(out);
        }
        if (state.status === 'completed') return done(state);
        pendingData = state.pendingData;
        // it stopped before the call that makes the post and took back that it is about to (Bluesky: a login or a picture failed)
        if (publishes && !steps.resumes && !steps.publishes(pendingData)) unclear = false;
      }
      await wait(waitMs(asked));
    }
  }

  /** The publishing call failed or its answer got lost: the platform is asked a few times whether the post is out. */
  private async publishedAfterAll(ask: () => Promise<PendingCheckResponse>) {
    for (let n = 0; n < RECHECKS; n++) {
      await timer(RECHECK_MS);
      const state = await ask().catch(() => null);
      if (state?.status === 'completed') return state;
    }
    return null;
  }
}

/** `fetch` through upstream's SSRF guard: Bluesky lookups follow the PDS address in a DID document, which is outside data. */
export const ssrfSafeHttp: Http = (url, init) =>
  fetch(url, { ...init, signal: AbortSignal.timeout(20_000), dispatcher: getSsrfSafeDispatcher() } as RequestInit);
