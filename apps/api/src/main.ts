import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { Logger } from '@nestjs/common';
import { AppModule } from './app.module';
import { configureApp } from './bootstrap';
import { loadEnv } from './config/env';

async function main() {
  const env = loadEnv();
  const app = await NestFactory.create(AppModule);
  configureApp(app, env);
  app.enableShutdownHooks();
  // Bind to loopback by default; the installer puts a TLS reverse proxy in front.
  await app.listen(env.port, process.env.API_HOST ?? '127.0.0.1');
  new Logger('Bootstrap').log(`Enderite API listening on ${process.env.API_HOST ?? '127.0.0.1'}:${env.port}`);
}
main().catch((e) => { console.error(e); process.exit(1); });
