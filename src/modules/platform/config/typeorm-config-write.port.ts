import { Injectable } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { ConfigSetting } from './config-setting.entity';
import {
  ConfigUpdateInput,
  ConfigUpdateOutcome,
  ConfigWritePort,
} from './config-write.port';

@Injectable()
export class TypeOrmConfigWritePort implements ConfigWritePort {
  async update(
    manager: EntityManager,
    input: ConfigUpdateInput,
  ): Promise<ConfigUpdateOutcome | null> {
    const repo = manager.getRepository(ConfigSetting);
    const row = await repo.findOne({
      where: { key: input.key },
      lock: { mode: 'pessimistic_write' },
    });
    if (!row) return null;

    const oldValue = row.value;
    row.value = input.value;
    row.updatedBy = input.updatedBy ?? null;
    await repo.save(row);
    return { key: row.key, oldValue, newValue: row.value };
  }
}
