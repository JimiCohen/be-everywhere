import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsOptional, IsString, Matches, MaxLength, MinLength, ValidateNested } from 'class-validator';

export class ComposeChannelDto {
  @IsString()
  @MaxLength(64)
  integrationId: string;

  /** write this channel's version now; false keeps `caption` as it is (locked or already fine) */
  @IsBoolean()
  regenerate: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(10000)
  caption?: string;
}

/** One master caption (plus media) to adapt for each channel (Phase 2b). */
export class ComposeDto {
  @IsString()
  @MinLength(1)
  @MaxLength(10000)
  masterCaption: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  link?: string;

  @IsOptional()
  @IsIn(['value_first', 'ask'])
  intent?: 'value_first' | 'ask';

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  mediaIds?: string[];

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => ComposeChannelDto)
  channels: ComposeChannelDto[];
}

/** Golden-set run (NEXT step 5): a subset of cases and platforms, or all of them. */
export class GoldenRunDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @Matches(/^g\d{2,3}$/, { each: true })
  caseIds?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(32, { each: true })
  platforms?: string[];

  @IsBoolean()
  judge: boolean;
}
