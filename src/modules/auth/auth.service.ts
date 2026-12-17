import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { AccountsWalletService } from '../accounts-wallet/accounts-wallet.service';
import { AUDIT_PORT, AuditPort } from '../platform/audit/audit.port';
import { AuthPayload } from './auth.types';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { hashPassword, verifyPassword } from './password';
import { User } from './user.entity';
import { UserRole } from './user-role.enum';
import { VerificationLevel } from './verification-level.enum';

export interface LoginResult {
  accessToken: string;
  role: UserRole;
  verificationLevel: VerificationLevel;
}

export interface RegisterResult extends LoginResult {
  userId: string;
  walletId: string;
  currency: string;
  available: string;
  held: string;
}

const PHONE_PATTERN = /^\+?\d{10,15}$/;

@Injectable()
export class AuthService {
  constructor(
    @InjectRepository(User)
    private readonly users: Repository<User>,
    private readonly jwt: JwtService,
    private readonly dataSource: DataSource,
    private readonly walletService: AccountsWalletService,
    @Inject(AUDIT_PORT)
    private readonly audit: AuditPort,
  ) {}

  /**
   * US-1: a new phone number becomes a BASIC customer plus a USER
   * wallet (0.00 EGP, derived from an empty ledger), atomically.
   * A duplicate phone is rejected with 409; the unique constraint
   * on users.phone is the race-safe backstop.
   */
  async register(dto: RegisterDto): Promise<RegisterResult> {
    const phone = String(dto?.phone ?? '').trim();
    const password = String(dto?.password ?? '');
    if (!PHONE_PATTERN.test(phone)) {
      throw new BadRequestException('A valid phone number is required');
    }
    if (password.length < 8) {
      throw new BadRequestException('Password must be at least 8 characters');
    }

    let userId: string;
    let walletId: string;
    try {
      const created = await this.dataSource.transaction(async (manager) => {
        const userRepo = manager.getRepository(User);
        const existing = await userRepo.findOne({ where: { phone } });
        if (existing) {
          throw new ConflictException('Phone already registered');
        }

        const user = await userRepo.save(
          userRepo.create({
            phone,
            passwordHash: hashPassword(password),
            role: UserRole.CUSTOMER,
            verificationLevel: VerificationLevel.BASIC,
          }),
        );
        const wallet = await this.walletService.createWalletForUserInTx(manager, user.id);
        await this.audit.record(manager, {
          actorUserId: user.id,
          action: 'USER_REGISTERED',
          entityType: 'User',
          entityId: user.id,
          reason: 'customer registration (US-1)',
          details: {
            phone,
            role: UserRole.CUSTOMER,
            verificationLevel: VerificationLevel.BASIC,
            walletId: wallet.id,
          },
        });
        return { userId: user.id, walletId: wallet.id };
      });
      userId = created.userId;
      walletId = created.walletId;
    } catch (err) {
      if (err instanceof ConflictException) throw err;
      // Concurrent registration raced the check above: the unique
      // users.phone constraint turns the loser into a 409, not a 500.
      if (isUniqueViolation(err)) {
        throw new ConflictException('Phone already registered');
      }
      throw err;
    }

    const accessToken = await this.jwt.signAsync({
      sub: userId,
      phone,
      role: UserRole.CUSTOMER,
      verificationLevel: VerificationLevel.BASIC,
    } satisfies AuthPayload);

    return {
      accessToken,
      userId,
      role: UserRole.CUSTOMER,
      verificationLevel: VerificationLevel.BASIC,
      walletId,
      currency: 'EGP',
      available: '0.00',
      held: '0.00',
    };
  }

  async login(dto: LoginDto): Promise<LoginResult> {
    if (!dto?.phone || !dto?.password) {
      throw new BadRequestException('phone and password are required');
    }

    const user = await this.users.findOne({ where: { phone: dto.phone } });
    if (!user || !verifyPassword(dto.password, user.passwordHash)) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const verificationLevel = user.verificationLevel ?? VerificationLevel.BASIC;
    const payload: AuthPayload = {
      sub: user.id,
      phone: user.phone,
      role: user.role,
      verificationLevel,
    };
    const accessToken = await this.jwt.signAsync(payload);

    return { accessToken, role: user.role, verificationLevel };
  }
}

function isUniqueViolation(err: unknown): boolean {
  const code = (err as { code?: string })?.code;
  if (code === '23505') return true;
  const driverError = (err as { driverError?: { code?: string } })?.driverError;
  if (driverError?.code === '23505') return true;
  return /duplicate key|unique/i.test(String((err as Error)?.message ?? err));
}
