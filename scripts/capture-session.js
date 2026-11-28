// Opens a Dealersip login window. A PERSON logs in (this script never types the password).
// When the dashboard loads it saves the session to state/session.json and then either:
//   - sends it straight to the running automation service, when SERVICE_URL and ADMIN_TOKEN
//     are set (env or .env), e.g. SERVICE_URL=https://automation.spedrix.com
//   - otherwise copies the cookie header to the Windows clipboard (never printed).
// It ticks 'Keep me signed in on this device' so the login lasts longer than ~2 hours.
//
//   npm run session:capture
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { chromium } = require('playwright');
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

(async () => {
  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto('https://app.dealersip.com/Login');
  // 'Keep me signed in on this device' gives a long-lasting login cookie instead of a ~2 hour one.
  await page.check('#keepSignedIn').catch(() => console.log('Tick "Keep me signed in on this device" before logging in.'));
  console.log('Log in to Dealersip in the opened window (5 minutes). Keep "Keep me signed in" ticked.');
  for (let i = 0; i < 300 && page.url().includes('/Login'); i++) await page.waitForTimeout(1000);
  if (page.url().includes('/Login')) {
    console.log('Not logged in within 5 minutes. Nothing saved.');
    await browser.close();
    process.exit(1);
  }
  await page.waitForTimeout(2000);
  const file = path.join(__dirname, '..', 'state', 'session.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await context.storageState({ path: file });
  // All Dealersip cookies (session + the long 'keep me signed in' one). Analytics cookies are skipped.
  const cookies = (await context.cookies('https://app.dealersip.com')).filter((c) => !/^_ga|^_gid|^_fbp/.test(c.name));
  await browser.close();
  if (!cookies.some((c) => c.name === 'ASP.NET_SessionId')) { console.log('Logged in, but no ASP.NET_SessionId cookie found.'); process.exit(1); }
  const now = Date.now() / 1000;
  for (const c of cookies) console.log(`  cookie ${c.name}: ${c.expires > 0 ? ((c.expires - now) / 86400).toFixed(1) + ' days' : 'until browser close'}`);
  const value = cookies.map((c) => `${c.name}=${c.value}`).join('; ');
  console.log(`Logged in. Session saved to ${file}. Do NOT click Sign Out in Dealersip.`);

  const serviceUrl = (process.env.SERVICE_URL || '').replace(/\/+$/, '');
  const token = process.env.ADMIN_TOKEN || '';
  if (serviceUrl && token) {
    const res = await fetch(`${serviceUrl}/admin/dealersip-session`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ cookie: value }),
    });
    const body = await res.json().catch(() => ({}));
    console.log(`Sent to ${serviceUrl}: HTTP ${res.status} ${body.message || body.error || ''}`);
    process.exit(res.ok ? 0 : 1);
  }
  execSync('clip', { input: value });
  console.log('Cookie copied to clipboard. Paste it into: npm run session:set -- --cookie "<paste>"  (where the service runs)');
})().catch((e) => { console.error(e.message); process.exit(1); });
