// One-tap Dealersip login from a phone.
//
// When the Dealersip login has expired, the service sends a WhatsApp message with a secret link.
// The link opens a page that shows the live screen of a real Chrome running on this server, at
// Dealersip's own login page. The person taps and types on their phone; taps and keys are passed
// to that Chrome, so they fill in the email and password and tick the captcha themselves.
// When Dealersip lets them in, the new session cookie is taken from that Chrome and stored, and
// the waiting cars are posted.
//
// The password goes through this server only as key presses to that Chrome: it is never stored or
// logged. The link works for one login and expires after 24 hours; the Chrome closes after 15
// minutes without use. Linux servers need a display for Chrome: run the service with `xvfb-run`.

import crypto from 'node:crypto';
import type http from 'node:http';
import { log } from './log';

const LINK_TTL_MS = 24 * 3600_000;
const IDLE_CLOSE_MS = 15 * 60_000;
const VIEWPORT = { width: 420, height: 820 };

type State = 'waiting' | 'done' | 'failed';

interface BrowserHandle {
  screenshot(): Promise<Buffer>;
  tap(x: number, y: number): Promise<void>;
  type(text: string): Promise<void>;
  press(key: string): Promise<void>;
  /** Cookies for app.dealersip.com once the page has left /Login, else null. */
  loggedInCookies(): Promise<string | null>;
  close(): Promise<void>;
}

/** Real Chrome via Playwright. Separate so tests can use a fake. */
export async function openDealersipBrowser(baseUrl: string, headless: boolean): Promise<BrowserHandle> {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ headless });
  const context = await browser.newContext({ viewport: VIEWPORT });
  const page = await context.newPage();
  await page.goto(`${baseUrl}/Login`);
  // Longer server-side login ("Keep me signed in on this device").
  await page.check('#keepSignedIn').catch(() => {});
  return {
    screenshot: () => page.screenshot({ type: 'jpeg', quality: 60 }),
    tap: (x, y) => page.mouse.click(x, y),
    type: (text) => page.keyboard.type(text, { delay: 20 }),
    press: (key) => page.keyboard.press(key),
    async loggedInCookies() {
      if (/\/login/i.test(page.url())) return null;
      const cookies = (await context.cookies(baseUrl)).filter((c) => !/^_ga|^_gid|^_fbp/.test(c.name));
      return cookies.some((c) => c.name === 'ASP.NET_SessionId') ? cookies.map((c) => `${c.name}=${c.value}`).join('; ') : null;
    },
    close: () => browser.close(),
  };
}

export interface RemoteLoginOptions {
  baseUrl: string;      // Dealersip
  publicUrl: string;    // this service, as reachable from a phone
  headless?: boolean;
  /** Stores and checks the new session; true when it works. */
  saveSession(cookie: string): Promise<boolean>;
  openBrowser?: typeof openDealersipBrowser;
  now?: () => number;
}

export class RemoteLogin {
  private token: string | null = null;
  private expiresAt = 0;
  private state: State = 'waiting';
  private browser: BrowserHandle | null = null;
  private opening: Promise<BrowserHandle> | null = null;
  private lastUse = 0;
  private watcher: NodeJS.Timeout | null = null;
  private shot: { at: number; jpeg: Buffer } | null = null;

  constructor(private readonly o: RemoteLoginOptions) {}

  private now() { return (this.o.now ?? Date.now)(); }

  /** A link for one login. Re-uses the open link while it is valid. */
  createLink(): string {
    if (!this.token || this.now() > this.expiresAt || this.state !== 'waiting') {
      this.token = crypto.randomBytes(18).toString('base64url');
      this.expiresAt = this.now() + LINK_TTL_MS;
      this.state = 'waiting';
    }
    return `${this.o.publicUrl.replace(/\/+$/, '')}/login/${this.token}`;
  }

  private valid(token: string): boolean {
    if (!this.token || this.now() > this.expiresAt) return false;
    const a = Buffer.from(token);
    const b = Buffer.from(this.token);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  private async ensureBrowser(): Promise<BrowserHandle> {
    this.lastUse = this.now();
    if (this.browser) return this.browser;
    if (!this.opening) {
      this.opening = (this.o.openBrowser ?? openDealersipBrowser)(this.o.baseUrl, this.o.headless ?? false);
      this.opening.then((b) => {
        this.browser = b;
        this.watcher = setInterval(() => void this.check(), 1000);
        this.watcher.unref?.();
      }).catch((error) => log.error('remote_login_browser_failed', { error })).finally(() => { this.opening = null; });
    }
    return this.opening;
  }

  /** Every second: logged in yet? Idle too long? */
  private async check() {
    const b = this.browser;
    if (!b) return;
    try {
      const cookie = await b.loggedInCookies();
      if (cookie) {
        const ok = await this.o.saveSession(cookie);
        this.state = ok ? 'done' : 'failed';
        log.info('remote_login_finished', { ok });
        if (ok) this.token = null;
        await this.closeBrowser();
        return;
      }
    } catch (error) {
      log.warn('remote_login_check_failed', { error });
    }
    if (this.now() - this.lastUse > IDLE_CLOSE_MS) await this.closeBrowser();
  }

  private async closeBrowser() {
    if (this.watcher) clearInterval(this.watcher);
    this.watcher = null;
    const b = this.browser;
    this.browser = null;
    this.shot = null;
    await b?.close().catch(() => {});
  }

  async stop() {
    await this.closeBrowser();
  }

  /**
   * Handles /login/<token>[/screen.jpg|/tap|/key|/status]. Returns false when the path is not ours.
   * Nothing typed is logged.
   */
  async handle(req: http.IncomingMessage, res: http.ServerResponse, path: string, body: () => Promise<string>): Promise<boolean> {
    const m = path.match(/^\/login\/([A-Za-z0-9_-]{10,64})(\/screen\.jpg|\/tap|\/key|\/status)?$/);
    if (!m) return false;
    const [, token, action = ''] = m;
    const json = (status: number, data: unknown) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(data)); };

    if (action === '/status') {
      // Answered even after the token was used, so the open page can show "Done".
      return json(200, { state: this.token === null && this.state === 'done' ? 'done' : this.valid(token) ? this.state : 'expired' }), true;
    }
    if (!this.valid(token)) {
      if (action === '') { res.writeHead(410, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(page(null)); return true; }
      return json(410, { error: 'link expired' }), true;
    }

    if (action === '') {
      void this.ensureBrowser().catch(() => {});
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
      res.end(page(token));
      return true;
    }
    if (action === '/screen.jpg') {
      const b = await this.ensureBrowser().catch(() => null);
      if (!b) return json(503, { error: 'browser not started' }), true;
      if (!this.shot || this.now() - this.shot.at > 300) this.shot = { at: this.now(), jpeg: await b.screenshot() };
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' });
      res.end(this.shot.jpeg);
      return true;
    }
    if (req.method !== 'POST') return json(405, { error: 'POST only' }), true;
    const b = await this.ensureBrowser().catch(() => null);
    if (!b) return json(503, { error: 'browser not started' }), true;
    let input: { x?: number; y?: number; text?: string; key?: string };
    try { input = JSON.parse((await body()) || '{}'); } catch { return json(400, { error: 'bad json' }), true; }
    if (action === '/tap') {
      const x = Number(input.x), y = Number(input.y);
      if (!(x >= 0 && x <= VIEWPORT.width && y >= 0 && y <= VIEWPORT.height)) return json(400, { error: 'bad position' }), true;
      await b.tap(x, y);
    } else {
      if (typeof input.text === 'string' && input.text.length <= 200) await b.type(input.text);
      if (input.key && ['Backspace', 'Enter', 'Tab'].includes(input.key)) await b.press(input.key);
    }
    this.shot = null;
    return json(200, { ok: true }), true;
  }
}

/** The phone page: live screen, tap anywhere, a box to type into. */
function page(token: string | null): string {
  if (!token) {
    return `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Dealersip login</title>
<body style="font-family:system-ui,sans-serif;padding:24px;max-width:480px;margin:auto">
<h2>Link expired or already used</h2><p>A new link is sent on WhatsApp when a login is needed.</p></body>`;
  }
  return `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Dealersip login</title>
<style>
  body{font-family:system-ui,sans-serif;margin:0;background:#f4f5f7;color:#111}
  .wrap{max-width:440px;margin:auto;padding:12px}
  h1{font-size:18px;margin:4px 0 6px} p{margin:4px 0 10px;font-size:14px;color:#444}
  #screen{width:100%;border:1px solid #ccc;border-radius:8px;background:#fff;touch-action:manipulation;display:block}
  .row{display:flex;gap:6px;margin-top:10px}
  input{flex:1;font-size:16px;padding:10px;border:1px solid #bbb;border-radius:8px}
  button{font-size:15px;padding:10px 12px;border:0;border-radius:8px;background:#1a56db;color:#fff}
  button.grey{background:#6b7280}
  #done{display:none;background:#e7f7ec;border:1px solid #9ad3ad;padding:16px;border-radius:8px;font-size:16px}
</style></head><body><div class="wrap">
<h1>Dealersip login</h1>
<p>1. Tap the email box on the screen, type below, press <b>Send</b>.<br>2. Same for the password.<br>3. Tick the captcha, then tap <b>Log in</b>.</p>
<div id="done"><b>Done.</b> The login is saved and waiting cars are being posted. You can close this page.</div>
<img id="screen" alt="Dealersip login screen" src="">
<div class="row"><input id="text" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Type here"><button id="send">Send</button></div>
<div class="row"><button class="grey" data-key="Backspace">Delete</button><button class="grey" data-key="Tab">Next box</button><button class="grey" data-key="Enter">Enter</button></div>
</div>
<script>
const base = location.pathname;
const img = document.getElementById('screen');
let busy = false;
function refresh(){ if(busy) return; busy = true; const next = new Image(); next.onload = () => { img.src = next.src; busy = false; }; next.onerror = () => { busy = false; }; next.src = base + '/screen.jpg?t=' + Date.now(); }
setInterval(refresh, 700); refresh();
async function post(path, data){ await fetch(base + path, {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(data)}); setTimeout(refresh, 150); }
img.addEventListener('click', (e) => { const r = img.getBoundingClientRect(); post('/tap', {x: Math.round((e.clientX - r.left) * img.naturalWidth / r.width), y: Math.round((e.clientY - r.top) * img.naturalHeight / r.height)}); });
document.getElementById('send').onclick = () => { const t = document.getElementById('text'); if (t.value) { post('/key', {text: t.value}); t.value = ''; } };
document.querySelectorAll('[data-key]').forEach((b) => b.onclick = () => post('/key', {key: b.dataset.key}));
setInterval(async () => { try { const s = await (await fetch(base + '/status')).json(); if (s.state === 'done') { document.getElementById('done').style.display = 'block'; img.style.display = 'none'; } } catch {} }, 2000);
</script></body></html>`;
}
