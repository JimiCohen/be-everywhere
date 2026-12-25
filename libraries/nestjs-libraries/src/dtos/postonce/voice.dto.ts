import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsOptional, IsString, MaxLength, MinLength, ValidateNested } from 'class-validator';

export class BannedCharDto {
  @IsString()
  @MaxLength(8)
  char: string;

  @IsString()
  @MaxLength(64)
  name: string;
}

export class BannedPhraseDto {
  @IsString()
  @MaxLength(200)
  phrase: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  replacement?: string;
}

export class VoiceRulesDto {
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => BannedCharDto)
  bannedChars: BannedCharDto[];

  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => BannedPhraseDto)
  bannedPhrases: BannedPhraseDto[];
}

/** The workspace voice profile (AR-8.1). */
export class VoiceProfileDto {
  @ValidateNested()
  @Type(() => VoiceRulesDto)
  rules: VoiceRulesDto;

  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(500, { each: true })
  tone: string[];

  /** the owner's own past posts, used as style examples only */
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(5000, { each: true })
  examples: string[];
}

/** One handle map entry (ALL-3): who someone is on one platform. */
export class HandleMapEntryDto {
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  label: string;

  @IsString()
  @MinLength(1)
  @MaxLength(32)
  platform: string;

  @IsString()
  @MinLength(1)
  @MaxLength(200)
  handle: string;
}
