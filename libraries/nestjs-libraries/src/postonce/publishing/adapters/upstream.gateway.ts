import { Injectable } from '@nestjs/common';
import type { Integration } from '@prisma/client';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { IntegrationManager } from '@gitroom/nestjs-libraries/integrations/integration.manager';
import { RefreshIntegrationService } from '@gitroom/nestjs-libraries/integrations/refresh.integration.service';
import { RefreshToken } from '@gitroom/nestjs-libraries/integrations/social.abstract';
import { getSsrfSafeDispatcher } from '@gitroom/nestjs-libraries/dtos/webhooks/ssrf.safe.dispatcher';
import type { ChannelRef, PublishRequest } from '../adapter';
import { PublishingRepository } from '../publishing.repository';
import type { AccountRef, Http, PublishSource, UpstreamGateway } from './upstream.adapter';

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
      throw Object.assign(new Error('This channel was removed. Connect it again, then retry.'), { type: 'bad_body' });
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

  async post(req: PublishRequest, source: PublishSource, message: string, pending = false) {
    const integration = await this.integration(req);
    if (integration.disabled) {
      throw Object.assign(new Error('This channel is turned off. Turn it on, then retry.'), { type: 'bad_body' });
    }
    const provider = this._manager.getSocialIntegration(integration.providerIdentifier);
    const media = await this._posts.updateMedia(source.postId, JSON.parse(source.image || '[]'), provider.convertToJPEG || false);
    const details = [{ id: source.postId, message, settings: JSON.parse(source.settings || '{}'), media }];
    if (pending && !provider.postPending) throw new Error('this provider cannot hand a post over');
    const call = (i: Integration) => (pending ? provider.postPending!(i.internalId, i.token, details, i) : provider.post(i.internalId, i.token, details, i));

    let res;
    try {
      res = await call(integration);
    } catch (e) {
      if (!(e instanceof RefreshToken)) throw e;
      const refreshed = await this.refreshed(integration, e.message || '');
      if (!refreshed) throw e;
      res = await call(refreshed);
    }
    const first = res?.[0];
    return { postId: first?.postId ? String(first.postId) : '', releaseURL: first?.releaseURL ?? '', pendingData: first?.pendingData };
  }
}

/** `fetch` through upstream's SSRF guard: Bluesky lookups follow the PDS address in a DID document, which is outside data. */
export const ssrfSafeHttp: Http = (url, init) =>
  fetch(url, { ...init, signal: AbortSignal.timeout(20_000), dispatcher: getSsrfSafeDispatcher() } as RequestInit);
