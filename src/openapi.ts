import { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';

export function setupOpenApi(app: INestApplication): void {
  const config = new DocumentBuilder()
    .setTitle('PayLink API')
    .setDescription('PayLink bill payment API')
    .setVersion('0.1.0')
    .build();
  const document = SwaggerModule.createDocument(app, config);
  // Internal worker->monolith commands are not part of the public API docs.
  for (const path of Object.keys(document.paths ?? {})) {
    if (path.startsWith('/internal/')) {
      delete document.paths[path];
    }
  }
  SwaggerModule.setup('api', app, document);
}
