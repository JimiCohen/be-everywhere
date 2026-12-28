import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsObject, IsOptional, IsString, Matches, MaxLength, ValidateNested } from 'class-validator';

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
}
