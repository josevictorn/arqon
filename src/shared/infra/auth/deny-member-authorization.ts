import { Injectable } from "@nestjs/common";
import {
  type MemberAuthorizationContext,
  MemberAuthorizationPort,
} from "@/shared/application/auth/member-authorization.port";

/** Default `MemberAuthorizationPort` (ADR-0042): nobody is a member of anything. */
@Injectable()
export class DenyMemberAuthorization extends MemberAuthorizationPort {
  getContext(): Promise<MemberAuthorizationContext> {
    return Promise.resolve({
      isMember: false,
      isSystemOwner: false,
      rawRules: [],
      requireMfa: false,
    });
  }
}
