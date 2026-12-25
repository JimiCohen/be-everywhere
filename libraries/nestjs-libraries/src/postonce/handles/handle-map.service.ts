import { Injectable } from '@nestjs/common';
import { getProfile } from '../profiles';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';
import { HandleMapRepository } from './handle-map.repository';

export class HandleMapError extends Error {}

/**
 * The handle map feeds the caption engine (ALL-3): `handles` are the accounts the model may tag on a
 * platform, `knownHandles` the accounts the validator accepts there. With no map at all, handles are
 * unchecked and the owner is asked to confirm them; once a map exists, a handle not mapped for that
 * platform is treated as one from another platform and blocked.
 */
@Injectable()
export class HandleMapService {
  constructor(private _repository: HandleMapRepository) {}

  list(organizationId: string) {
    return this._repository.list(organizationId);
  }

  /** The map for every platform at once: one read per post, however many channels it has. */
  async forOrganization(organizationId: string) {
    const rows = await this._repository.list(organizationId);
    return (platform: string) => {
      const mine = rows.filter((r) => r.platform === platform);
      return {
        handles: mine.map((r) => ({ label: r.label, handle: `@${r.handle}` })),
        knownHandles: rows.length ? new Set(mine.map((r) => r.handle.toLowerCase())) : null,
      };
    };
  }

  async forPlatform(organizationId: string, platform: string) {
    return (await this.forOrganization(organizationId))(platform);
  }

  async save(organizationId: string, entry: { label: string; platform: string; handle: string }) {
    const label = entry.label.trim();
    const handle = entry.handle.trim().replace(/^@/, '');
    if (!label) throw new HandleMapError('Give the person or brand a name.');
    if (!getProfile(entry.platform)) throw new HandleMapError(`${entry.platform} is not a platform ${BRAND.name} knows.`);
    if (!handle || /\s/.test(handle)) throw new HandleMapError('A handle has no spaces. Write it as it appears on the platform, like @name.');
    return this._repository.save(organizationId, { label, platform: entry.platform, handle });
  }

  remove(organizationId: string, id: string) {
    return this._repository.remove(organizationId, id);
  }
}
