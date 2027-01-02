import { Injectable } from '@nestjs/common';
import { ReviewAccountRepository } from './review-account.repository';

/** The account of a platform's reviewer (D-208). Asked by the command only; no route reaches it. */
@Injectable()
export class ReviewAccountService {
  constructor(private _repository: ReviewAccountRepository) {}

  other() {
    return this._repository.other();
  }

  create(account: { id: string; email: string; passwordHash: string }) {
    return this._repository.create(account);
  }
}
