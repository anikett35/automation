# Run on an always-on server (with the one-tap Dealersip login link)

Why: on a server with a real Chrome, the "Dealersip login needed" alert on WhatsApp carries a link.
The dealer taps it, sees the Dealersip login page on their phone, logs in (including reCAPTCHA), and
the waiting cars post by themselves. No PC, no commands. Works on any Ubuntu server (Oracle Always
Free, sir's server, any VPS). Needs 2 GB RAM or more.

## 1. Server
- Oracle Cloud Always Free: create an *Ampere A1* instance (Ubuntu 22.04, 2 OCPU, 4 GB RAM). Open ports
  **80 and 443** in the instance's security list (Networking > VCN > Security List > Ingress rules).
- Any other server: same, just open ports 80 and 443.

## 2. A name for the server (free HTTPS needs one)
- Easiest: a free name at duckdns.org (example: `capitalcars-bot.duckdns.org`) pointing to the server's public IP.
- Or any domain/subdomain you own, with an A record to the server IP.

## 3. Install Docker (once)
```
sudo apt update && sudo apt install -y docker.io docker-compose-v2 git
sudo systemctl enable --now docker
sudo ufw allow 80,443/tcp   # only if ufw is on
```
On Oracle Ubuntu also run: `sudo iptables -I INPUT -p tcp -m multiport --dports 80,443 -j ACCEPT`

## 4. Get the code and settings
```
git clone https://github.com/anikett35/automation.git && cd automation
cp .env.example .env
nano .env
```
In `.env` set (copy the values from Render > Environment):
`WAPKIT_*`, `AI_API_KEY`, `ALLOWED_SENDERS`, `ADMIN_TOKEN`, `ALERT_TO`, `DEALERSIP_SITE_URL` and add
`DOMAIN=capitalcars-bot.duckdns.org` (your name from step 2).
Leave `REDIS_URL` empty: the server keeps its state in the `state/` folder.

## 5. Start
```
sudo docker compose up -d --build
sudo docker compose logs -f app      # look for: "listening"
```
Check: `https://<DOMAIN>/health` shows `{"ok":true,...}`.

## 6. Point Wapkit at the new server
Wapkit > Webhooks: change the URL to `https://<DOMAIN>/webhooks/wapkit` (same secret). Then stop the
Render service, so two servers do not answer the same message.

## 7. First login
Send the login alert once, to get the link on WhatsApp:
```
curl -X POST https://<DOMAIN>/admin/login-alert -H "Authorization: Bearer <ADMIN_TOKEN>"
```
Tap the link on the phone, log in to Dealersip (keep "Keep me signed in" ticked), wait for "Logged in".
From then on the bot sends this alert by itself whenever the login is lost.

## Updating
```
cd automation && git pull && sudo docker compose up -d --build
```
