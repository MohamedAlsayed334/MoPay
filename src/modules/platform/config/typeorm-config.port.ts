import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { ConfigSetting } from './config-setting.entity';
import { ConfigPort } from './config.port';

@Injectable()
export class TypeOrmConfigPort implements ConfigPort {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  async get(key: string): Promise<string | undefined> {
    const row = await this.dataSource
      .getRepository(ConfigSetting)
      .findOne({ where: { key } });
    return row?.value;
  }
}
