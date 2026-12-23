import type { Role, UserClaims } from './tokens.js';

export interface User {
  id: string;
  email: string | null;
  guest: boolean;
  role: Role;
}

export interface Session {
  user: User;
  userAccessToken: string;
  accessExpiresAt: number;
  refreshToken: string;
}

/**
 * Who a buyer is (docs/design/accounts.md, section 9). The queue, cart and checkout only
 * ever see a user id, so a managed provider can replace the built-in one behind this.
 */
export interface AuthProvider {
  guest(): Promise<Session>;
  signup(email: string, password: string, guestToken?: string): Promise<Session>;
  signin(email: string, password: string, ip: string, guestToken?: string): Promise<Session>;
  refresh(refreshToken: string): Promise<Session>;
  signoutEverywhere(userId: string): Promise<void>;
  verifyAccess(userAccessToken: string): Promise<UserClaims>;
  user(claims: UserClaims): Promise<User>;
  /**
   * Whether this user may act as an admin right now: the role is read from the store on
   * every call, and the password is checked again. False for anyone who isn't an admin;
   * throws 401 `password_required` or 403 `invalid_credentials` for an admin.
   */
  checkAdmin(userId: string, password: string | undefined): Promise<boolean>;
}
