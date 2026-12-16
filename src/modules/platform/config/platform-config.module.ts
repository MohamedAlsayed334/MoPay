import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ConfigSetting } from './config-setting.entity';
import { CONFIG_PORT } from './config.port';
import { TypeOrmConfigPort } from './typeorm-config.port';

@Global()
@Module({
  imports: [TypeOrmModule.forFeature([ConfigSetting])],
  providers: [{ provide: CONFIG_PORT, useClass: TypeOrmConfigPort }],
  exports: [CONFIG_PORT],
})
export class PlatformConfigModule {}
