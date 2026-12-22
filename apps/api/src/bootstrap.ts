import { INestApplication, ValidationPipe } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { json, NextFunction, Request, Response } from 'express';
import { API_PREFIX } from '@enderite/shared';
import { AllExceptionsFilter } from './common/all-exceptions.filter';
import { Env } from './config/env';
import { IpPolicyService } from './access/ip-policy.service';
import { API_VERSION } from './health/health.controller';
import { PrismaService } from './prisma/prisma.service';
import { CryptoService } from './common/crypto.service';
import { requestContext } from './common/request-context';
import { ApiKeysService } from './auth/api-keys.service';
import { docsGate } from './auth/docs-gate';

/** Shared by main.ts and the e2e tests so tests exercise the real pipeline. */
export function configureApp(app: INestApplication, env: Env) {
  (app as any).set?.('trust proxy', 'loopback');
  app.setGlobalPrefix(API_PREFIX.replace(/^\//, ''));
  app.use(app.get(IpPolicyService).middleware()); // first: a refused address gets nothing, not even a login page's API
  app.use(requestContext());
  app.use(helmet());
  app.use(cookieParser());
  // The default 100 kB JSON limit applies everywhere except the editor's save route (files up to 2 MiB, JSON-escaped).
  // Registered before Nest's own parser, which then skips the already-parsed body.
  // (Wrapped in an anonymous function: Nest detects an applied parser by the layer name "jsonParser" and would then skip its own.)
  const editorJson = json({ limit: '8mb' });
  app.use(`${API_PREFIX}/servers/:id/files/content`, (req: Request, res: Response, next: NextFunction) => editorJson(req, res, next));
  app.enableCors({ origin: env.panelOrigin, credentials: true });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.useGlobalFilters(new AllExceptionsFilter());

  // the API description is for signed-in administrators only (registered before Swagger's own routes)
  app.use(docsGate(app.get(PrismaService), app.get(CryptoService), app.get(ApiKeysService)));
  const doc = SwaggerModule.createDocument(
    app,
    new DocumentBuilder()
      .setTitle('Enderite API').setVersion(API_VERSION).setDescription('Enderite panel API (v1)')
      .addBearerAuth().addCookieAuth('enderite_session').build(),
  );
  SwaggerModule.setup('api/docs', app, doc);
}
