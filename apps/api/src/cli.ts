import 'reflect-metadata';
import { join } from 'node:path';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { AuthService } from './auth/auth.service';
import { NodesService } from './nodes/nodes.service';
import { IpPolicyService } from './access/ip-policy.service';
import { loadEnv } from './config/env';
import { runMigrations } from './db/migrate';

/**
 * Admin CLI used by the installer and operators. Secrets are read from environment variables, not argv,
 * so they never land in shell history or `ps` output.
 *   migrate
 *   create-admin                 ENDERITE_ADMIN_USER, ENDERITE_ADMIN_PASSWORD
 *   reset-admin                  ENDERITE_ADMIN_USER, ENDERITE_ADMIN_PASSWORD: new password, 2FA off, signed out everywhere
 *   reset-ip-policy              open the panel to every address again (the way back in after a mistake in Settings → Access)
 *   register-node --name N --fqdn H --port P --scheme http|https [--local] [--fingerprint HEX]
 *   list-nodes                   JSON array of {id,name,fqdn,port,isLocal} (used by the installer to stay idempotent)
 *   check-nodes                  live signed/pinned request to every node's daemon; exit 1 if any fails
 */
async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const env = loadEnv();
  if (cmd === 'migrate') {
    const r = await runMigrations(env.databaseUrl, join(__dirname, '..', 'prisma', 'migrations'), console.log);
    console.log(`Migrations applied: ${r.applied.length}, already up to date: ${r.alreadyApplied.length}`);
    return;
  }
  process.env.ENDERITE_DISABLE_POLLER = 'true';
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  try {
    if (cmd === 'create-admin') {
      const u = process.env.ENDERITE_ADMIN_USER, p = process.env.ENDERITE_ADMIN_PASSWORD;
      if (!u || !p) throw new Error('Set ENDERITE_ADMIN_USER and ENDERITE_ADMIN_PASSWORD');
      const a = await app.get(AuthService).createAdmin(u, p);
      console.log(`Created administrator "${a.username}"`);
    } else if (cmd === 'reset-admin') {
      const u = process.env.ENDERITE_ADMIN_USER, p = process.env.ENDERITE_ADMIN_PASSWORD;
      if (!u || !p) throw new Error('Set ENDERITE_ADMIN_USER and ENDERITE_ADMIN_PASSWORD');
      const r = await app.get(AuthService).resetAdminFromCli(u, p);
      console.log(`Reset administrator "${r.username}": new password set${r.twoFactorCleared ? ', two-factor authentication turned off' : ''}, all sessions and API tokens revoked, passkeys removed`);
    } else if (cmd === 'reset-ip-policy') {
      const was = await app.get(IpPolicyService).reset();
      console.log(was ? 'The IP access policy was restricted; it is now open to everyone again (the lists you saved are kept).' : 'The IP access policy was already open to everyone.');
    } else if (cmd === 'register-node') {
      const arg = (n: string) => { const i = rest.indexOf(`--${n}`); return i >= 0 ? rest[i + 1] : undefined; };
      const name = arg('name'), fqdn = arg('fqdn');
      if (!name || !fqdn) throw new Error('--name and --fqdn are required');
      const r = await app.get(NodesService).create(
        { name, fqdn, port: Number(arg('port') ?? 8443), scheme: (arg('scheme') as 'http' | 'https') ?? 'https', isLocal: rest.includes('--local'), tlsFingerprint: arg('fingerprint') },
        null, null,
      );
      // Machine-readable on stdout so the installer can capture it.
      console.log(JSON.stringify(r.daemonConfig));
    } else if (cmd === 'list-nodes') {
      const nodes = await app.get(NodesService).list();
      console.log(JSON.stringify(nodes.map((n) => ({ id: n.id, name: n.name, fqdn: n.fqdn, port: n.port, isLocal: n.isLocal }))));
    } else if (cmd === 'check-nodes') {
      const svc = app.get(NodesService);
      const nodes = await svc.list();
      if (nodes.length === 0) throw new Error('No nodes are registered');
      let failed = 0;
      for (const n of nodes) {
        try {
          const s = await svc.system(n.id);
          console.log(`OK   ${n.name}: daemon ${s.daemonVersion}, docker ${s.dockerAvailable ? s.dockerVersion ?? 'available' : 'UNAVAILABLE'}, ${s.cpuCores} cores`);
          if (!s.dockerAvailable) failed++;
        } catch (e) {
          failed++;
          console.log(`FAIL ${n.name}: ${(e as Error).message}`);
        }
      }
      if (failed) process.exitCode = 1;
    } else {
      throw new Error(`Unknown command "${cmd}". Use: migrate | create-admin | reset-admin | reset-ip-policy | register-node | list-nodes | check-nodes`);
    }
  } finally {
    await app.close();
  }
}
main().catch((e) => { console.error(`Error: ${e.message}`); process.exit(1); });
