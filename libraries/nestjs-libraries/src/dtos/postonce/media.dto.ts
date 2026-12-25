import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDefined,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
  ValidationArguments,
  ValidatorConstraint,
  ValidatorConstraintInterface,
  Validate,
} from 'class-validator';

/** Owner overrides: rule IDs mapped to on or off, nothing else. */
@ValidatorConstraint({ name: 'ruleOverrides', async: false })
export class RuleOverrides implements ValidatorConstraintInterface {
  validate(value: unknown) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const entries = Object.entries(value);
    return entries.length <= 50 && entries.every(([k, v]) => /^[A-Z]{2,4}-[A-Z0-9-]{1,12}$/.test(k) && typeof v === 'boolean');
  }

  defaultMessage(args: ValidationArguments) {
    return `${args.property} must map rule IDs (like ALL-11) to true or false`;
  }
}

export class TimeWindowDto {
  @IsNumber()
  @Min(0)
  startSec: number;

  @IsNumber()
  @Min(0)
  endSec: number;
}

export class CaptionCueDto extends TimeWindowDto {
  @IsString()
  @MaxLength(500)
  text: string;
}

/** An owner-approved crop of the source, in its displayed pixels. */
export class CropBoxDto {
  @IsInt()
  @Min(0)
  x: number;

  @IsInt()
  @Min(0)
  y: number;

  @IsInt()
  @Min(1)
  width: number;

  @IsInt()
  @Min(1)
  height: number;
}

export class RenditionTargetDto {
  @IsString()
  @MaxLength(40)
  platform: string;

  @IsString()
  @MaxLength(40)
  format: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => TimeWindowDto)
  edit?: TimeWindowDto;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  part?: number;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => CaptionCueDto)
  captions?: CaptionCueDto[];

  @IsOptional()
  @IsNumber()
  @Min(0.1)
  @Max(10)
  aspect?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  coverAtSec?: number;

  @IsOptional()
  @ValidateNested()
  @Type(() => CropBoxDto)
  crop?: CropBoxDto;

  @IsOptional()
  @Validate(RuleOverrides)
  overrides?: Record<string, boolean>;

  @IsOptional()
  @IsBoolean()
  replace?: boolean;
}

export class BuildRenditionsDto {
  @IsDefined()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(40)
  @ValidateNested({ each: true })
  @Type(() => RenditionTargetDto)
  targets: RenditionTargetDto[];
}

export class QuoteCardDto {
  @IsString()
  @MaxLength(2000)
  text: string;

  @IsString()
  @MaxLength(40)
  platform: string;

  @IsString()
  @MaxLength(40)
  format: string;
}

export class DocumentDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500) // a request-size guard; the page limit itself comes from the profile
  @IsString({ each: true })
  mediaIds: string[];

  @IsString()
  @MaxLength(40)
  platform: string;

  @IsString()
  @MaxLength(40)
  format: string;
}
