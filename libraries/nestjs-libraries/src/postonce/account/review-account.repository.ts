import { Injectable } from '@nestjs/common';
import { PrismaRepository } from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import { REVIEW_PREFIX } from './review-workspace';

/** Finds and makes the account of a platform's reviewer (D-208). */
@Injectable()
export class ReviewAccountRepository {
  constructor(private _organization: PrismaRepository<'organization'>) {}

  /** A review account that is still there: an erased one leaves an empty row behind, marked as deleted. */
  async other() {
    const row = await this._organization.model.organization.findFirst({ where: { id: { startsWith: REVIEW_PREFIX }, deletedAt: null }, select: { id: true } });
    return row?.id ?? null;
  }

  /** `passwordHash` is the hash of a random password that is kept nowhere. */
  create({ id, email, passwordHash }: { id: string; email: string; passwordHash: string }) {
    return this._organization.model.organization.create({
      data: {
        id,
        name: 'Platform review',
        users: {
          create: {
            role: 'SUPERADMIN',
            user: { create: { email, activated: true, password: passwordHash, providerName: 'LOCAL', providerId: '', timezone: 0 } },
          },
        },
      },
      select: { id: true },
    });
  }
}
