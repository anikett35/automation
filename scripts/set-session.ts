import 'dotenv/config';
import fs from 'node:fs';

/**
 * Stores a Dealersip login session in this service's state (Redis or the state file).
 * Run it where the service runs, with the same .env.
 *
 *   npm run session:set -- --cookie "ASP.NET_SessionId=abc123"
 *   npm run session:set -- --state state/session.json      (Playwright file from capture-session)
 *
 * Or, from any computer, without server access:
 *   curl -X POST https://<service>/admin/dealersip-session -H "Authorization: Bearer <ADMIN_TOKEN>" \
 *        -H "Content-Type: application/json" -d '{"cookie":"ASP.NET_SessionId=abc123"}'
 */

import { loadConfig } from '../src/config';
import { openStore } from '../src/store';
import { WapkitClient } from '../src/wapkit';
import { CarAutomation, defaultDeps } from '../src/automation';

function cookieFromState(file: string): string {
  const state = JSON.parse(fs.readFileSync(file, 'utf8')) as { cookies?: Array<{ name: string; value: string }> };
  return (state.cookies ?? []).filter((c) => c.name === 'ASP.NET_SessionId').map((c) => `${c.name}=${c.value}`).join('; ');
}

async function main() {
  const args = process.argv.slice(2);
  const arg = (n: string) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
  const cookie = arg('--cookie') ?? (arg('--state') ? cookieFromState(arg('--state')!) : '');
  if (!cookie) throw new Error('Pass --cookie "ASP.NET_SessionId=..." or --state <session.json>.');

  const cfg = loadConfig();
  const store = openStore(cfg.redisUrl, cfg.stateFile);
  const automation = new CarAutomation(cfg, store, defaultDeps(cfg, new WapkitClient(cfg.wapkit.baseUrl, cfg.wapkit.apiKey)));
  const result = await automation.setSession(cookie);
  automation.stop();
  await store.close();
  console.log(result.message + (result.ok ? ` Stored in ${cfg.redisUrl ? 'Redis' : cfg.stateFile}. ${result.requeued} waiting car batch(es) will post when the service runs.` : ''));
  process.exit(result.ok ? 0 : 1);
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
