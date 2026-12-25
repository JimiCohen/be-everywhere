import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaRepository } from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import type { VoiceProfileInput } from './voice-profile';

/** The workspace voice profile (AR-8.1). One row per organization; every read and write is scoped by it (AR-0.1). */
@Injectable()
export class VoiceProfileRepository {
  constructor(private _voice: PrismaRepository<'voiceProfile'>) {}

  get(organizationId: string) {
    return this._voice.model.voiceProfile.findUnique({
      where: { organizationId },
      select: { rules: true, tone: true, examples: true },
    });
  }

  save(organizationId: string, v: VoiceProfileInput) {
    const data = {
      rules: v.rules as unknown as Prisma.InputJsonObject,
      tone: v.tone,
      examples: v.examples as unknown as Prisma.InputJsonArray,
    };
    return this._voice.model.voiceProfile.upsert({
      where: { organizationId },
      create: { organizationId, bannedWords: [], ...data },
      update: data,
      select: { rules: true, tone: true, examples: true },
    });
  }
}
