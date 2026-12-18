import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { ConfigSetting } from './config-setting.entity';
import { ConfigPort } from './config.port';

@Injectable()
export class TypeOrmConfigPort implements ConfigPort {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  async get(key: string, manager?: EntityManager): Promise<string | undefined> {
    const repo = manager
      ? manager.getRepository(ConfigSetting)
      : this.dataSource.getRepository(ConfigSetting);
    const row = await repo.findOne({ where: { key } });
    return row?.value;
  }
}
