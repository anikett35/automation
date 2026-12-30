// HTTP entry point of the car-listing automation.
//
//   POST /webhooks/wapkit           Wapkit webhook (event message.received, signed)
//   GET  /health                    status: config problems, Dealersip login
//   POST /admin/dealersip-session   { "cookie": "ASP.NET_SessionId=..." }   (Bearer ADMIN_TOKEN)
//   POST /admin/run                 post every open batch now               (Bearer ADMIN_TOKEN)
//   POST /admin/login-link          a one-tap Dealersip login link          (Bearer ADMIN_TOKEN)
//   POST /admin/facebook-test       one UNPUBLISHED test post on the Facebook Page (Bearer ADMIN_TOKEN)
//   GET  /login/<token>             the login page itself (see remote-login.ts)
//
// Run: npm start   (env: see .env.example)

import 'dotenv/config';
import http from 'node:http';
import crypto from 'node:crypto';
import { configProblems, loadConfig } from './config';
import { openStore, keys } from './store';
import { log } from './log';
import { parseMessageReceived, verifySignature, WapkitClient } from './wapkit';
import { CarAutomation, defaultDeps } from './automation';
import { RemoteLogin } from './remote-login';
import { facebookEnabled, pageAccessToken, postUnpublishedTest } from './facebook';
import { publishInstagramPhoto } from './instagram';
import { privacyPage, termsPage } from './legal-pages';
import { cachePut, newPhotoId } from './media-store';

const MAX_BODY = 1024 * 1024;
const KEEPALIVE_MS = 4 * 60_000;
const STAY_AWAKE_MS = 10 * 60_000;

/**
 * Render stops a free service after 15 minutes without a request from outside, and starting it again takes
 * about a minute: the dealer's "hi" waits that long for the menu. A request to its own public address counts,
 * so the service stays up. Render sets RENDER_EXTERNAL_URL itself; anywhere else nothing is called.
 * Returns the function that stops it.
 */
export function stayAwake(address = process.env.RENDER_EXTERNAL_URL, request: typeof fetch = fetch): () => void {
  if (!address) return () => {};
  const url = `${address.replace(/\/+$/, '')}/health`;
  const timer = setInterval(() => {
    request(url, { signal: AbortSignal.timeout(30_000) })
      .then((res) => { if (!res.ok) log.warn('stay_awake_failed', { status: res.status }); return res.arrayBuffer(); })
      .catch((error) => log.warn('stay_awake_failed', { error }));
  }, STAY_AWAKE_MS);
  timer.unref?.();
  return () => clearInterval(timer);
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function send(res: http.ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function adminAllowed(req: http.IncomingMessage, token: string): boolean {
  if (!token) return false;
  const given = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function createServer(automation: CarAutomation, cfg = loadConfig(), remoteLogin: RemoteLogin | null = null) {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    try {
      // One-tap Dealersip login page (/login/<secret token>...). Nothing typed there is logged.
      if (remoteLogin && url.pathname.startsWith('/login/') && (await remoteLogin.handle(req, res, url.pathname, () => readBody(req)))) return;

      // Public pages Meta asks for (Facebook app: privacy policy and terms URLs).
      // Car photos for Make.com / Instagram (random, short-lived ids; see media-store.ts).
      if (req.method === 'GET' && url.pathname.startsWith('/media/')) {
        const photo = await automation.servePhoto(url.pathname.slice('/media/'.length));
        if (!photo) return send(res, 404, { error: 'not found' });
        res.writeHead(200, { 'Content-Type': photo.mimeType, 'Cache-Control': 'no-store' });
        return res.end(Buffer.from(photo.bytes));
      }
      if (req.method === 'GET' && (url.pathname === '/privacy' || url.pathname === '/terms')) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(url.pathname === '/privacy' ? privacyPage() : termsPage());
      }

      if (req.method === 'GET' && url.pathname === '/health') {
        const session = await automation.getSession();
        return send(res, 200, { ok: true, problems: configProblems(cfg), dealersipSessionStored: !!session, uptimeSeconds: Math.floor(process.uptime()) });
      }

      if (req.method === 'POST' && url.pathname === '/webhooks/wapkit') {
        const raw = await readBody(req);
        const signature = (req.headers['x-wapkit-signature'] ?? req.headers['x-sosync-signature']) as string | undefined;
        if (!verifySignature(cfg.wapkit.webhookSecret, raw, signature)) {
          // Never log the secret or the signature itself; only enough to tell "no secret set in
          // Wapkit" (no header) from "different secret" (header present).
          log.warn('webhook_rejected', { reason: signature ? 'signature does not match WAPKIT_WEBHOOK_SECRET' : 'no X-Wapkit-Signature header (webhook saved without a secret)' });
          return send(res, 401, { error: 'invalid signature' });
        }
        const event = parseMessageReceived(raw);
        if (!event) return send(res, 200, { status: 'ignored' }); // other events are fine, just not for us
        const result = await automation.onMessage(event);
        return send(res, 200, { status: result });
      }

      // Make sends the Facebook / Instagram post ids back here; we reply to the dealer with the links.
      if (req.method === 'POST' && url.pathname === '/webhooks/make-result') {
        const key = req.headers['x-make-apikey'];
        const given = typeof key === 'string' ? Buffer.from(key) : Buffer.alloc(0);
        const expected = Buffer.from(cfg.make.apiKey);
        if (!cfg.make.apiKey || given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
          return send(res, 401, { error: 'unauthorized' });
        }
        const body = JSON.parse((await readBody(req)) || '{}') as {
          replyTo?: string; facebookPostId?: string; instagramPermalink?: string;
        };
        if (!body.replyTo) return send(res, 400, { error: 'replyTo required' });
        const links = {
          facebook: body.facebookPostId ? `https://www.facebook.com/${body.facebookPostId}` : undefined,
          instagram: body.instagramPermalink || undefined,
        };
        const sent = await automation.sendSocialLinks(body.replyTo, links);
        return send(res, 200, { sent });
      }

      if (req.method === 'POST' && url.pathname.startsWith('/admin/')) {
        if (!adminAllowed(req, cfg.adminToken)) return send(res, 401, { error: 'unauthorized' });
        if (url.pathname === '/admin/dealersip-session') {
          const body = JSON.parse((await readBody(req)) || '{}') as { cookie?: string };
          if (!body.cookie) return send(res, 400, { error: 'JSON body { "cookie": "ASP.NET_SessionId=..." } required' });
          const result = await automation.setSession(body.cookie);
          return send(res, result.ok ? 200 : 400, result);
        }
        if (url.pathname === '/admin/login-alert') {
          return send(res, 200, { sent: await automation.sendLoginAlert() });
        }
        if (url.pathname === '/admin/login-link') {
          if (!remoteLogin) return send(res, 400, { error: 'PUBLIC_URL is not set' });
          return send(res, 200, { url: remoteLogin.createLink() });
        }
        if (url.pathname === '/admin/facebook-test') {
          if (!facebookEnabled(cfg.facebook)) return send(res, 400, { error: 'FB_PAGE_ID and FB_PAGE_TOKEN are not set' });
          // Step by step, so a failure says where it happened (no token values are returned).
          let pageToken: string;
          try {
            pageToken = await pageAccessToken(cfg.facebook);
          } catch (error) {
            return send(res, 502, { ok: false, step: 'page-token', error: error instanceof Error ? error.message : String(error) });
          }
          try {
            const postId = await postUnpublishedTest({ ...cfg.facebook, token: pageToken });
            return send(res, 200, { ok: true, postId, note: 'Unpublished test post created. Delete it on the Page after checking.' });
          } catch (error) {
            return send(res, 502, { ok: false, step: 'post', error: error instanceof Error ? error.message : String(error) });
          }
        }
        if (url.pathname === '/admin/media-upload') {
          // Test photos only: holds one image for 10 minutes and returns its public URL (Instagram needs a public URL).
          const chunks: Buffer[] = [];
          let size = 0;
          for await (const c of req) { size += (c as Buffer).length; if (size > 8 * 1024 * 1024) return send(res, 413, { error: 'too large' }); chunks.push(c as Buffer); }
          const mime = String(req.headers['content-type'] ?? 'image/jpeg');
          if (!mime.startsWith('image/')) return send(res, 400, { error: 'send an image Content-Type' });
          const id = newPhotoId();
          cachePut(id, Buffer.concat(chunks), mime);
          return send(res, 200, { url: `${cfg.mediaBaseUrl}/media/${id}` });
        }
        if (url.pathname === '/admin/instagram-test') {
          if (!facebookEnabled(cfg.facebook)) return send(res, 400, { error: 'FB_PAGE_ID and FB_PAGE_TOKEN are not set' });
          const body = JSON.parse((await readBody(req)) || '{}') as { imageUrl?: string; caption?: string };
          if (!body.imageUrl) return send(res, 400, { error: 'JSON body { "imageUrl": "https://...jpg (4:5 to 1.91:1)" } required' });
          try {
            const pageToken = await pageAccessToken(cfg.facebook);
            const mediaId = await publishInstagramPhoto(cfg.facebook, pageToken, body.imageUrl, body.caption ?? 'Test from the car bot - delete me');
            return send(res, 200, { ok: true, mediaId });
          } catch (error) {
            return send(res, 502, { ok: false, error: error instanceof Error ? error.message : String(error) });
          }
        }
        if (url.pathname === '/admin/run') {
          const n = await automation.resume();
          return send(res, 200, { scheduled: n });
        }
      }

      send(res, 404, { error: 'not found' });
    } catch (error) {
      log.error('request_failed', { path: url.pathname, error });
      send(res, 500, { error: 'internal error' });
    }
  });
}

async function main() {
  const cfg = loadConfig();
  for (const p of configProblems(cfg)) log.warn('config_problem', { problem: p });
  const store = openStore(cfg.redisUrl, cfg.stateFile);
  const wapkit = new WapkitClient(cfg.wapkit.baseUrl, cfg.wapkit.apiKey);
  const deps = defaultDeps(cfg, wapkit);
  const automation = new CarAutomation(cfg, store, deps);
  // Login link in the "login expired" WhatsApp alert, when this service has a public address.
  const remoteLogin = cfg.publicUrl
    ? new RemoteLogin({
      baseUrl: cfg.dealersip.baseUrl,
      publicUrl: cfg.publicUrl,
      headless: cfg.loginBrowserHeadless,
      saveSession: async (cookie) => (await automation.setSession(cookie)).ok,
    })
    : null;
  if (remoteLogin) deps.loginLink = () => remoteLogin.createLink();

  const resumed = await automation.resume();
  if (!(await store.get(keys.session))) log.warn('config_problem', { problem: 'No Dealersip session stored yet (POST /admin/dealersip-session or npm run session:set).' });
  void automation.keepAliveTick();
  void automation.aiTick();
  const keepAlive = setInterval(() => { void automation.keepAliveTick(); void automation.aiTick(); }, KEEPALIVE_MS);
  const letSleep = stayAwake();

  const server = createServer(automation, cfg, remoteLogin);
  server.listen(cfg.port, () => log.info('listening', { port: cfg.port, store: cfg.redisUrl ? 'redis' : cfg.stateFile, resumedBatches: resumed }));

  const shutdown = () => {
    clearInterval(keepAlive);
    letSleep();
    automation.stop();
    void remoteLogin?.stop();
    server.close(() => { void store.close().then(() => process.exit(0)); });
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

// Started directly (npm start), not imported by tests.
if (/[\\/]server\.(ts|js)$/.test(process.argv[1] ?? '')) {
  // One bad step must never take the whole service down (and loop on restart): log it instead.
  process.on('unhandledRejection', (error) => log.error('unhandled_rejection', { error }));
  process.on('uncaughtException', (error) => log.error('uncaught_exception', { error }));
  main().catch((error) => { log.error('startup_failed', { error }); process.exit(1); });
}
