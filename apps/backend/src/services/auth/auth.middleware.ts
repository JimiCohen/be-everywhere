import {
  onlySuspendedLeft,
  ownsSuspendedWorkspace,
  SUSPENDED,
  usableWorkspaces,
} from '@gitroom/nestjs-libraries/postonce/account/suspension';
import {
  REVIEW_CLOSED,
  reviewClosed,
  reviewOnly,
} from '@gitroom/nestjs-libraries/postonce/account/review-workspace';
import { Injectable, NestMiddleware } from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';
import { AuthService } from '@gitroom/helpers/auth/auth.service';
import { User } from '@prisma/client';
import { OrganizationService } from '@gitroom/nestjs-libraries/database/prisma/organizations/organization.service';
import { UsersService } from '@gitroom/nestjs-libraries/database/prisma/users/users.service';
import { getCookieUrlFromDomain } from '@gitroom/helpers/subdomain/subdomain.management';
import { HttpForbiddenException } from '@gitroom/nestjs-libraries/services/exception.filter';
import { MastraService } from '@gitroom/nestjs-libraries/chat/mastra.service';
import { setSentryUserContext } from '@gitroom/nestjs-libraries/sentry/initialize.sentry';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';

export const removeAuth = (res: Response) => {
  res.cookie('auth', '', {
    domain: getCookieUrlFromDomain(process.env.FRONTEND_URL!),
    ...(!process.env.NOT_SECURED
      ? {
          secure: true,
          httpOnly: true,
          sameSite: 'none',
        }
      : {}),
    expires: new Date(0),
    maxAge: -1,
  });
  res.header('logout', 'true');
};

// the selected org or impersonated user is gone: refuse the request instead
// of running it elsewhere, and let the app reload without the stale cookie
const refuseStaleSelection = (res: Response, cookie: string) => {
  res.cookie(cookie, '', {
    domain: getCookieUrlFromDomain(process.env.FRONTEND_URL!),
    ...(!process.env.NOT_SECURED
      ? {
          secure: true,
          httpOnly: true,
          sameSite: 'none',
        }
      : {}),
    expires: new Date(0),
    maxAge: -1,
  });
  res.header('reload', 'true');
  res.status(403).send();
};

// PostOnce (D-174): the session cookie is SameSite=None, so the browser sends it
// with a form on any other website, and a form asks no CORS first. A request
// that changes something has to come from our own pages. A browser always says
// where such a request comes from, and a page cannot change what it says. Only a
// phone app says nothing; it sends the session header, which no form can add
const fromAnotherSite = (req: Request) =>
  !['GET', 'HEAD', 'OPTIONS'].includes(req.method) &&
  req.headers['sec-fetch-site'] !== 'same-origin' &&
  (req.headers.origin
    ? ![process.env.FRONTEND_URL, process.env.MAIN_URL].includes(
        req.headers.origin
      )
    : !req.headers.auth);

@Injectable()
export class AuthMiddleware implements NestMiddleware {
  constructor(
    private _organizationService: OrganizationService,
    private _userService: UsersService
  ) {}
  async use(req: Request, res: Response, next: NextFunction) {
    // The browser's own (httpOnly) session first: a page can set the header,
    // so it never replaces the visitor's account. Clients without cookies
    // (the mobile app) send the header
    const auth = req.cookies.auth || req.headers.auth;
    if (!auth) {
      throw new HttpForbiddenException();
    }
    // answered here: HttpForbiddenException would also sign the person out
    if (req.cookies.auth && fromAnotherSite(req)) {
      res.status(403).json({
        message: `This did not come from our own page. Please open ${BRAND.name} and try again.`,
      });
      return;
    }
    try {
      // Verify the JWT signature only. Never trust authorization-relevant
      // claims (id, isSuperAdmin, activated) from the token body — always
      // re-resolve the user from the database using the id.
      const payload = AuthService.verifyJWT(auth) as
        | (User & { type?: string })
        | null;
      const orgHeader = req.cookies.showorg || req.headers.showorg;

      if (!payload?.id || typeof payload.id !== 'string') {
        throw new HttpForbiddenException();
      }

      // a reset link or an activation link is not a session
      if (payload.type === 'forgot' || payload.activated === false) {
        throw new HttpForbiddenException();
      }

      let user = (await this._userService.getUserById(payload.id)) as User | null;

      if (!user) {
        throw new HttpForbiddenException();
      }

      if (!user.activated) {
        throw new HttpForbiddenException();
      }

      // signed before the password was reset or the account was activated
      if (AuthService.issuedBefore(payload, user.sessionsValidAfter)) {
        throw new HttpForbiddenException();
      }

      const impersonate = req.cookies.impersonate || req.headers.impersonate;
      if (user?.isSuperAdmin && impersonate) {
        const loadImpersonate = await this._organizationService.getUserOrg(
          impersonate
        );

        if (loadImpersonate) {
          user = loadImpersonate.user;
          user.isSuperAdmin = true;
          delete user.password;

          // eslint-disable-next-line @typescript-eslint/ban-ts-comment
          // @ts-expect-error
          req.user = user;

          // @ts-ignore
          loadImpersonate.organization.users =
            loadImpersonate.organization.users.filter(
              (f) => f.userId === user.id
            );
          // eslint-disable-next-line @typescript-eslint/ban-ts-comment
          // @ts-expect-error
          req.org = loadImpersonate.organization;

          setSentryUserContext({
            userId: user.id,
            email: user.email,
            orgId: loadImpersonate.organization.id,
            paymentId: loadImpersonate.organization.paymentId,
          });
          next();
          return;
        }

        refuseStaleSelection(res, 'impersonate');
        return;
      }

      delete user.password;
      const memberOf = await this._organizationService.getOrgsByUserId(
        user.id
      );
      // PostOnce (D-194): answered here, so the person reads why
      if (ownsSuspendedWorkspace(memberOf) || onlySuspendedLeft(memberOf)) {
        res.status(403).json({ message: SUSPENDED });
        return;
      }
      // PostOnce (D-208): a reviewer's sign-in ends with their workspace
      if (reviewClosed(memberOf, process.env)) {
        res.status(403).json({ message: REVIEW_CLOSED });
        return;
      }
      const organization = usableWorkspaces(reviewOnly(memberOf));
      const selectedOrg = orgHeader
        ? organization.find((org) => org.id === orgHeader)
        : undefined;

      if (orgHeader && !selectedOrg) {
        refuseStaleSelection(res, 'showorg');
        return;
      }

      const setOrg =
        selectedOrg ||
        organization.find((org) => org.subscription) ||
        organization[0];

      if (!setOrg) {
        throw new HttpForbiddenException();
      }

      if (!setOrg.apiKey) {
        await this._organizationService.updateApiKey(setOrg.id);
      }

      // eslint-disable-next-line @typescript-eslint/ban-ts-comment
      // @ts-expect-error
      req.user = user;

      // eslint-disable-next-line @typescript-eslint/ban-ts-comment
      // @ts-expect-error
      req.org = setOrg;

      setSentryUserContext({
        userId: user.id,
        email: user.email,
        orgId: setOrg.id,
        paymentId: setOrg.paymentId,
      });
    } catch (err) {
      throw new HttpForbiddenException();
    }
    next();
  }
}
