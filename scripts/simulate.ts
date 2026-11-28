import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Local test without WhatsApp or Wapkit: feeds texts and image files through the same
 * code a real dealer message goes through (intake -> batch -> AI -> Dealersip -> photos)
 * and prints the WhatsApp replies instead of sending them. Posts to the real Dealersip.
 *
 *   npm run simulate -- --state state/session.json --text-file car.txt front.jpg side.jpg
 *   npm run simulate -- --state state/session.json --text "price: 6.5 lakh" --text "vin: MA3..."
 *   npm run simulate -- --reset
 *
 * Runs are linked like one chat: a car held for missing details is continued by the next run.
 * State: state/simulation-state.json (separate from the real service).
 */

import { loadConfig, type Config } from '../src/config';
import { FileStore, keys } from '../src/store';
import { CarAutomation, defaultDeps, type Sender } from '../src/automation';
import { WapkitClient, type MessageReceivedEvent } from '../src/wapkit';

const BOT = 'simulated-bot';
const DEALER = '910000000000';
const LEAD = 'simulated-lead';

async function main() {
  const args = process.argv.slice(2);
  const texts: string[] = [];
  const files: string[] = [];
  let stateFile: string | undefined;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--text') texts.push(args[++i] ?? '');
    else if (args[i] === '--text-file') texts.push(fs.readFileSync(args[++i] ?? '', 'utf8'));
    else if (args[i] === '--state') stateFile = args[++i];
    else if (args[i] !== '--reset') files.push(path.resolve(args[i]));
  }

  const base = loadConfig();
  const cfg: Config = { ...base, wapkit: { ...base.wapkit, botPhoneIds: [BOT] }, allowedSenders: [DEALER] };
  const store = new FileStore('state/simulation-state.json');
  const sender: Sender = { botPhoneId: BOT, from: DEALER, leadId: LEAD };

  if (args.includes('--reset')) {
    await store.del(keys.batch(BOT, DEALER), keys.pending(BOT, DEALER), keys.lock(BOT, DEALER), keys.active);
    console.log('Simulated dealer reset.');
    return;
  }
  for (const f of files) if (!fs.existsSync(f)) throw new Error(`File not found: ${f}`);
  if (files.length === 0 && texts.length === 0) throw new Error('Pass image files and/or --text / --text-file.');

  const mime = (f: string) => (/\.png$/i.test(f) ? 'image/png' : 'image/jpeg');
  const automation = new CarAutomation(cfg, store, {
    ...defaultDeps(cfg, new WapkitClient(cfg.wapkit.baseUrl, cfg.wapkit.apiKey)),
    // Images: the "message id" is the file path.
    async download(messageId) { return { bytes: new Uint8Array(fs.readFileSync(messageId)), mimeType: mime(messageId) }; },
    async reply(_s, text) { console.log(`\n--- WhatsApp reply to dealer ---\n${text}\n--------------------------------`); },
    async alert(text) { console.log(`(alert) ${text}`); },
  });

  if (stateFile) {
    const state = JSON.parse(fs.readFileSync(stateFile, 'utf8')) as { cookies?: Array<{ name: string; value: string }> };
    const cookie = (state.cookies ?? []).filter((c) => c.name === 'ASP.NET_SessionId').map((c) => `${c.name}=${c.value}`).join('; ');
    const r = await automation.setSession(cookie);
    if (!r.ok) throw new Error(r.message);
  }
  if (!(await automation.getSession())) throw new Error('No Dealersip session: pass --state state/session.json (npm run session:capture).');

  const event = (id: string, type: string, content: string): MessageReceivedEvent => ({
    event: 'message.received',
    timestamp: new Date().toISOString(),
    data: {
      message: { id, leadId: LEAD, direction: 'INBOUND', channel: 'whatsapp', content, type, createdAt: new Date().toISOString() },
      lead: { id: LEAD, phoneNumber: DEALER, botPhoneId: BOT, name: 'Simulated dealer' },
    },
  });
  let n = 0;
  for (const t of texts) await automation.onMessage(event(`text-${Date.now()}-${n++}`, 'text', t));
  for (const f of files) await automation.onMessage(event(f, 'image', '📎 Image received'));
  automation.stop(); // no timers: run the batch now
  await automation.processBatch(sender);

  if (await store.get(keys.pending(BOT, DEALER))) console.log('\nCar held for missing details. Run again with --text "..." to continue, or --reset.');
}

main().then(() => process.exit(0)).catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
