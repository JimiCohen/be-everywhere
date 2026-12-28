import {
  IsDefined,
  IsIn,
  IsString,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { makeId } from '@gitroom/nestjs-libraries/services/make.is';
import { NEW_PASSWORD_MIN_LENGTH } from '@gitroom/nestjs-libraries/postonce/auth/sign-in.limits';

export class ForgotReturnPasswordDto {
  @IsString()
  @IsDefined()
  @MinLength(NEW_PASSWORD_MIN_LENGTH)
  password: string;

  @IsString()
  @IsDefined()
  @IsIn([makeId(10)], {
    message: 'Passwords do not match',
  })
  @ValidateIf((o) => o.password !== o.repeatPassword)
  repeatPassword: string;

  @IsString()
  @IsDefined()
  @MinLength(5)
  token: string;
}
