import { Injectable } from '@nestjs/common';
import type { Integration } from '@prisma/client';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { IntegrationManager } from '@gitroom/nestjs-libraries/integrations/integration.manager';
import { RefreshIntegrationService } from '@gitroom/nestjs-libraries/integrations/refresh.integration.service';
import { RefreshToken } from '@gitroom/nestjs-libraries/integrations/social.abstract';
import { getSsrfSafeDispatcher } from '@gitroom/nestjs-libraries/dtos/webhooks/ssrf.safe.dispatcher';
import type { PublishRequest } from '../adapter';
import { PublishingRepository } from '../publishing.repository';
import type { Http, PublishSource, UpstreamGateway } from './upstream.adapter';

/**
 * Nest wiring (D-056): connects the tested adapter to upstream services. It
 * loads the post and the decrypted integration by ID (AR-8.7), maps media the
 * way upstream's post activity does, and calls the provider's `post` once. A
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

  private async integration(req: PublishRequest): Promise<Integration> {
    const integration = await this._integrations.getIntegrationById(req.organizationId, req.integrationId);
    if (!integration || integration.deletedAt) {
      throw Object.assign(new Error('This channel was removed. Connect it again, then retry.'), { type: 'bad_body' });
    }
    return integration;
  }

  async account(req: PublishRequest) {
    const i = await this.integration(req);
    return { internalId: i.internalId, profile: i.profile ?? null, token: i.token };
  }

  async post(req: PublishRequest, source: PublishSource, message: string) {
    const integration = await this.integration(req);
    if (integration.disabled) {
      throw Object.assign(new Error('This channel is turned off. Turn it on, then retry.'), { type: 'bad_body' });
    }
    const provider = this._manager.getSocialIntegration(integration.providerIdentifier);
    const media = await this._posts.updateMedia(source.postId, JSON.parse(source.image || '[]'), provider.convertToJPEG || false);
    const details = [{ id: source.postId, message, settings: JSON.parse(source.settings || '{}'), media }];
    const call = (i: Integration) => provider.post(i.internalId, i.token, details, i);

    let res;
    try {
      res = await call(integration);
    } catch (e) {
      if (!(e instanceof RefreshToken)) throw e;
      const refreshed = await this._refresh.refresh(integration, e.message || '').catch(() => false as const);
      if (!refreshed || !refreshed.accessToken) throw e;
      res = await call({ ...integration, token: refreshed.accessToken, refreshToken: refreshed.refreshToken || integration.refreshToken });
    }
    const first = res?.[0];
    return { postId: first?.postId ? String(first.postId) : '', releaseURL: first?.releaseURL ?? '' };
  }
}

/** `fetch` through upstream's SSRF guard: Bluesky lookups follow the PDS address in a DID document, which is outside data. */
export const ssrfSafeHttp: Http = (url, init) =>
  fetch(url, { ...init, signal: AbortSignal.timeout(20_000), dispatcher: getSsrfSafeDispatcher() } as RequestInit);
