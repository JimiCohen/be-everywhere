import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import { clientAddress, TOO_MANY_ATTEMPTS } from './sign-in.limits';

/** Route guard for register, login, forgot password and resend activation (D-191). */
@Injectable()
export class SignInThrottlerGuard extends ThrottlerGuard {
  protected override errorMessage = TOO_MANY_ATTEMPTS;

  protected override async getTracker(req: Record<string, any>): Promise<string> {
    return clientAddress(req.headers, req.socket?.remoteAddress, process.env);
  }
}
