import { Type } from 'class-transformer';
import { IsDefined, IsString, IsUrl, MaxLength, ValidateNested } from 'class-validator';

export class PushSubscriptionKeysDto {
  @IsString()
  @IsDefined()
  @MaxLength(200)
  p256dh: string;

  @IsString()
  @IsDefined()
  @MaxLength(100)
  auth: string;
}

/** A browser PushSubscription, as `subscription.toJSON()` returns it. */
export class PushSubscriptionDto {
  @IsUrl({ protocols: ['https'], require_protocol: true })
  @MaxLength(1000)
  endpoint: string;

  @IsDefined()
  @ValidateNested()
  @Type(() => PushSubscriptionKeysDto)
  keys: PushSubscriptionKeysDto;
}

export class PushUnsubscribeDto {
  @IsString()
  @IsDefined()
  @MaxLength(1000)
  endpoint: string;
}
