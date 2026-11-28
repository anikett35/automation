import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

/**
 * End-to-end test on this computer: the REAL service (HTTP server, webhook signature check,
 * batching, AI, Dealersip) against a FAKE Wapkit that speaks Wapkit's real contracts:
 *   - sends signed `message.received` webhooks to POST /webhooks/wapkit
 *   - serves photos on GET /api/v1/media/:id   (checks the API key)
 *   - receives replies on POST /api/v1/messages/send and prints them
 * Production Wapkit and WhatsApp are not used. Dealersip and the AI are real.
 *
 *   npm run e2e -- --state state/session.json --text-file car.txt photo1.jpg \
 *                  --next --text "interior: Black" --text "vin: TEST..."
 * Each "--next" starts the dealer's next turn (sent after the bot's reply to the previous one).
 * "--dry-run": real AI, RC lookup and trim list, but nothing is posted to Dealersip.
 */

import { loadConfig, type Config } from '../src/config';
import { FileStore } from '../src/store';
import { WapkitClient } from '../src/wapkit';
import { CarAutomation, defaultDeps } from '../src/automation';
import { createServer } from '../src/server';

const BOT = '1275683485624949';
const DEALER = '919800000001';
const LEAD = 'e2e-lead-1';
const API_KEY = 'cx_e2e_fake_key';
const SECRET = 'whsec_e2e_fake_secret';

interface Turn { texts: string[]; files: string[] }

function parseArgs(argv: string[]) {
  const turns: Turn[] = [{ texts: [], files: [] }];
  let state: string | undefined;
  let dryRun = false;
  for (let i = 0; i < argv.length; i++) {
    const t = turns[turns.length - 1];
    if (argv[i] === '--next') turns.push({ texts: [], files: [] });
    else if (argv[i] === '--text') t.texts.push(argv[++i] ?? '');
    else if (argv[i] === '--text-file') t.texts.push(fs.readFileSync(argv[++i] ?? '', 'utf8'));
    else if (argv[i] === '--state') state = argv[++i];
    else if (argv[i] === '--dry-run') dryRun = true;
    else t.files.push(path.resolve(argv[i]));
  }
  return { turns: turns.filter((t) => t.texts.length || t.files.length), state, dryRun };
}

const listen = (server: http.Server) => new Promise<string>((resolve) => {
  server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`));
});

async function main() {
  const { turns, state, dryRun } = parseArgs(process.argv.slice(2));
  if (turns.length === 0) throw new Error('Pass --text / --text-file / image files (use --next between turns).');
  for (const t of turns) for (const f of t.files) if (!fs.existsSync(f)) throw new Error(`File not found: ${f}`);

  // ── fake Wapkit ──
  const media = new Map<string, string>(); // message id -> file
  const replies: string[] = [];
  let waiter: ((text: string) => void) | null = null;
  const fakeWapkit = http.createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${API_KEY}`) { res.writeHead(401).end('{"error":"bad key"}'); return; }
    const url = new URL(req.url ?? '/', 'http://x');
    const mediaMatch = url.pathname.match(/^\/api\/v1\/media\/(.+)$/);
    if (req.method === 'GET' && mediaMatch) {
      const file = media.get(decodeURIComponent(mediaMatch[1]));
      if (!file) { res.writeHead(404).end('{"error":"Media not found"}'); return; }
      res.writeHead(200, { 'Content-Type': /\.png$/i.test(file) ? 'image/png' : 'image/jpeg' }).end(fs.readFileSync(file));
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/v1/messages/send') {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        const msg = JSON.parse(body) as { leadId?: string; to?: string; type?: string; text: string; options?: Array<{ id: string; title: string }> };
        // type "interactive" (WAPKIT_INTERACTIVE=1): buttons / list, each shown with what a tap sends back.
        const buttons = msg.type === 'interactive' && msg.options
          ? '\n' + msg.options.map((o) => `[ ${o.title} ]   tap = "[Button Clicked: ${o.id} | ${o.title}]"`).join('\n')
          : '';
        console.log(`\n📱 WhatsApp to dealer ${DEALER} (via fake Wapkit /messages/send${msg.type === 'interactive' ? ', BUTTONS' : ''}):\n${msg.text}${buttons}\n`);
        replies.push(msg.text);
        waiter?.(msg.text);
        res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"success":true}');
      });
      return;
    }
    res.writeHead(404).end('{}');
  });
  const wapkitUrl = await listen(fakeWapkit);

  // ── the real service, pointed at the fake Wapkit ──
  const base = loadConfig();
  const cfg: Config = {
    ...base,
    wapkit: { baseUrl: wapkitUrl, apiKey: API_KEY, webhookSecret: SECRET, botPhoneIds: [BOT], interactive: base.wapkit.interactive },
    allowedSenders: [DEALER],
    batchIdleMs: 3_000,
    stateFile: 'state/e2e-state.json',
  };
  const store = new FileStore(cfg.stateFile);
  const deps = defaultDeps(cfg, new WapkitClient(cfg.wapkit.baseUrl, cfg.wapkit.apiKey));
  if (dryRun) {
    // Everything real (AI, RC lookup, trim list) except the final post: nothing reaches Dealersip's inventory.
    deps.create = async (_s, _c, input) => { console.log('[dry-run] would create:', JSON.stringify({ trimId: input.trimId, stockNumber: input.stockNumber, details: input.details })); return 999999; };
    deps.upload = async (_s, _pid, _b, name) => { console.log('[dry-run] would upload photo', name); };
  }
  const automation = new CarAutomation(cfg, store, deps);
  if (state) {
    const st = JSON.parse(fs.readFileSync(state, 'utf8')) as { cookies?: Array<{ name: string; value: string }> };
    const cookie = (st.cookies ?? []).filter((c) => c.name === 'ASP.NET_SessionId').map((c) => `${c.name}=${c.value}`).join('; ');
    const r = await automation.setSession(cookie);
    if (!r.ok) throw new Error(r.message + ' Run: npm run session:capture');
  }
  const service = createServer(automation, cfg);
  const serviceUrl = await listen(service);
  console.log(`fake Wapkit: ${wapkitUrl}   service: ${serviceUrl}   (batch window 3 s)`);

  // ── the dealer's turns, as signed webhooks ──
  let seq = 0;
  const webhook = async (type: string, content: string) => {
    const id = `${Date.now().toString(16)}${(seq++).toString(16).padStart(8, '0')}`.slice(-24).padStart(24, '0');
    const body = JSON.stringify({
      event: 'message.received',
      timestamp: new Date().toISOString(),
      data: {
        message: { id, leadId: LEAD, direction: 'INBOUND', channel: 'whatsapp', content, type, createdAt: new Date().toISOString() },
        lead: { id: LEAD, phoneNumber: DEALER, botPhoneId: BOT, name: 'Dealer' },
      },
    });
    const signature = crypto.createHmac('sha256', SECRET).update(body).digest('hex');
    const res = await fetch(`${serviceUrl}/webhooks/wapkit`, { method: 'POST', body, headers: { 'Content-Type': 'application/json', 'X-Wapkit-Signature': signature } });
    return { id, status: res.status, result: await res.json() };
  };

  for (const [n, turn] of turns.entries()) {
    console.log(`\n── Dealer turn ${n + 1}: ${turn.texts.length} text(s), ${turn.files.length} photo(s) ──`);
    const replied = new Promise<string>((resolve, reject) => {
      waiter = resolve;
      setTimeout(() => reject(new Error('No reply within 4 minutes.')), 240_000).unref();
    });
    for (const t of turn.texts) {
      const r = await webhook('text', t);
      console.log(`  webhook text  -> ${r.status} ${JSON.stringify(r.result)}`);
    }
    for (const f of turn.files) {
      const r = await webhook('image', '📎 Image received');
      media.set(r.id, f);
      console.log(`  webhook photo ${path.basename(f)} -> ${r.status} ${JSON.stringify(r.result)}`);
    }
    await replied;
    waiter = null;
  }

  automation.stop();
  service.close();
  fakeWapkit.close();
  await store.close();
  console.log(`Done. ${replies.length} WhatsApp repl${replies.length === 1 ? 'y' : 'ies'}.`);
}

main().then(() => process.exit(0)).catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
