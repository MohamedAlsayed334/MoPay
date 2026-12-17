import { UserRole } from './user-role.enum';
import { VerificationLevel } from './verification-level.enum';

export interface AuthPayload {
  sub: string;
  phone: string;
  role: UserRole;
  /** Absent on tokens issued before US-1; treat as BASIC. */
  verificationLevel?: VerificationLevel;
}
