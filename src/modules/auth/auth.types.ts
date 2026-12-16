import { UserRole } from './user-role.enum';

export interface AuthPayload {
  sub: string;
  phone: string;
  role: UserRole;
}
