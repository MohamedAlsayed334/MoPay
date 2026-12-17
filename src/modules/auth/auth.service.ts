import {
  BadRequestException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AuthPayload } from './auth.types';
import { LoginDto } from './dto/login.dto';
import { verifyPassword } from './password';
import { User } from './user.entity';
import { UserRole } from './user-role.enum';

export interface LoginResult {
  accessToken: string;
  role: UserRole;
}

@Injectable()
export class AuthService {
  constructor(
    @InjectRepository(User)
    private readonly users: Repository<User>,
    private readonly jwt: JwtService,
  ) {}

  async login(dto: LoginDto): Promise<LoginResult> {
    if (!dto?.phone || !dto?.password) {
      throw new BadRequestException('phone and password are required');
    }

    const user = await this.users.findOne({ where: { phone: dto.phone } });
    if (!user || !verifyPassword(dto.password, user.passwordHash)) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const payload: AuthPayload = {
      sub: user.id,
      phone: user.phone,
      role: user.role,
    };
    const accessToken = await this.jwt.signAsync(payload);

    return { accessToken, role: user.role };
  }
}
