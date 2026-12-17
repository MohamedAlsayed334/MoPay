import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ConfigSetting } from './config-setting.entity';
import { CONFIG_PORT } from './config.port';
import { CONFIG_WRITE_PORT } from './config-write.port';
import { TypeOrmConfigPort } from './typeorm-config.port';
import { TypeOrmConfigWritePort } from './typeorm-config-write.port';

@Global()
@Module({
  imports: [TypeOrmModule.forFeature([ConfigSetting])],
  providers: [
    { provide: CONFIG_PORT, useClass: TypeOrmConfigPort },
    { provide: CONFIG_WRITE_PORT, useClass: TypeOrmConfigWritePort },
  ],
  exports: [CONFIG_PORT, CONFIG_WRITE_PORT],
})
export class PlatformConfigModule {}
