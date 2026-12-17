import {
  BadRequestException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AccountsWalletService } from '../accounts-wallet/accounts-wallet.service';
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
    private readonly walletService: AccountsWalletService,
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

    // ADR-0003: Accounts & Wallet owns users/wallets and performs the
    // registration write (user + wallet + audit in one transaction,
    // duplicate phone -> 409). Auth only validates input, hashes the
    // password, and mints the token below.
    const { userId, walletId } = await this.walletService.registerCustomer({
      phone,
      passwordHash: hashPassword(password),
    });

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
