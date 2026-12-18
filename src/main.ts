import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { setupOpenApi } from './openapi';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  // Dev demo page (frontend/) may be opened as a file, so allow cross-origin
  // calls from a browser. Same-origin use at /demo does not need this.
  app.enableCors();

  // Serve the static demo client at /demo when present (Docker image copies
  // frontend/ next to dist/; in dev this resolves to the repo frontend/).
  const frontendDir = join(__dirname, '..', 'frontend');
  if (existsSync(join(frontendDir, 'index.html'))) {
    app.useStaticAssets(frontendDir, { prefix: '/demo', index: ['index.html'] });
  }

  setupOpenApi(app);

  const port = Number(process.env.PORT ?? 3000);
  await app.listen(port);
}

void bootstrap();
