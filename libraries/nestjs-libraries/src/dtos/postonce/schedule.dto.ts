import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsInt, IsISO8601, IsObject, IsOptional, IsString, Matches, MaxLength, ValidateNested } from 'class-validator';

export class ScheduleVariantDto {
  @IsString()
  @MaxLength(64)
  integrationId: string;

  /** the text exactly as it will post; checked against the platform's profile, never cut */
  @IsString()
  @MaxLength(10000)
  caption: string;

  /** rule IDs the owner said yes to, like X-7 for the X link price */
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @Matches(/^[A-Z]{1,8}(-[A-Z0-9]{1,12}){1,3}$/, { each: true })
  confirmations: string[];

  /** the choices from the platform's posting screen; its publisher keeps only what it knows and checks it (D-183) */
  @IsOptional()
  @IsObject()
  settings?: Record<string, unknown>;

  /** the content hash the owner approved (AR-5.3); Schedule refuses content that does not match it */
  @IsOptional()
  @Matches(/^[a-f0-9]{64}$/)
  approvedHash?: string;

  @IsOptional()
  @IsBoolean()
  locked?: boolean;
}

export class ScheduleDto {
  /** wall-clock time in timeZone */
  @Matches(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/)
  localTime: string;

  @IsString()
  @MaxLength(64)
  timeZone: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => ScheduleVariantDto)
  variants: ScheduleVariantDto[];

  /** the master caption the versions were adapted from */
  @IsOptional()
  @IsString()
  @MaxLength(10000)
  masterCaption?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  mediaIds?: string[];

  /** the draft it was written in, which goes away when the post is scheduled (D-226) */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  draftId?: string;

  /** when that draft was last saved, as the person read it */
  @IsOptional()
  @IsISO8601()
  draftSeen?: string;
}

export class DraftVariantDto {
  @IsString()
  @MaxLength(64)
  integrationId: string;

  @IsString()
  @MaxLength(10000)
  caption: string;

  @IsOptional()
  @IsObject()
  settings?: Record<string, unknown>;

  @IsOptional()
  @IsBoolean()
  locked?: boolean;
}

/** A post that is not finished: no channel is needed yet, and no approval is kept (D-226). */
export class DraftDto {
  @Matches(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/)
  localTime: string;

  @IsString()
  @MaxLength(64)
  timeZone: string;

  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => DraftVariantDto)
  variants: DraftVariantDto[];

  @IsString()
  @MaxLength(10000)
  masterCaption: string;

  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  mediaIds: string[];

  /** when the draft was last saved, as the person read it */
  @IsOptional()
  @IsISO8601()
  seen?: string;
}

/** A table of posts as the person chose it (CSV). */
export class DraftTableDto {
  @IsString()
  @MaxLength(1_000_000)
  csv: string;

  @IsString()
  @MaxLength(64)
  timeZone: string;
}

export class DraftTableSaveDto extends DraftTableDto {
  /** the rows the person saw as good */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @IsInt({ each: true })
  rows: number[];
}

/** One of an account's own posts, to be written for other channels and saved as a draft (D-228). Its words are read at the platform, not sent here. */
export class ReusePostDto {
  @IsString()
  @MaxLength(512)
  postId: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  integrationIds: string[];

  /** the time the draft opens with */
  @Matches(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/)
  localTime: string;

  @IsString()
  @MaxLength(64)
  timeZone: string;
}
