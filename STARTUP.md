# Production setup on Linux (Ubuntu 22.04 / 24.04)

The API is a plain Node.js service behind nginx. Only nginx faces the network; Node and PostgreSQL listen on localhost.

## 1. Packages

```bash
sudo apt update && sudo apt install -y nginx postgresql ufw
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt install -y nodejs
```

## 2. Service user and folders

```bash
sudo useradd --system --home /opt/altusvera --shell /usr/sbin/nologin altusvera
sudo mkdir -p /opt/altusvera /var/lib/altusvera/uploads /var/lib/altusvera/private-uploads /var/backups/altusvera
sudo chown -R altusvera:altusvera /var/lib/altusvera /var/backups/altusvera
sudo chmod 750 /var/lib/altusvera /var/backups/altusvera
```

## 3. Database

```bash
sudo -u postgres psql -c "CREATE ROLE altusvera_app LOGIN PASSWORD 'STRONG_PASSWORD';"
sudo -u postgres psql -c "CREATE DATABASE altusvera OWNER altusvera_app;"
```

PostgreSQL listens on localhost only by default; keep it that way (`listen_addresses = 'localhost'`).

## 4. API

```bash
sudo cp -r backend /opt/altusvera/
cd /opt/altusvera/backend
sudo npm ci && sudo npm run build && sudo npm prune --omit=dev
sudo cp .env.example .env && sudo nano .env      # fill in every value
sudo chown -R root:altusvera /opt/altusvera && sudo chmod 640 /opt/altusvera/backend/.env
```

In `.env`: `NODE_ENV=production`, `TRUST_PROXY=1`, `ALLOWED_ORIGINS` = your real HTTPS origins, a fresh random `JWT_SECRET`, and `FILE_ENCRYPTION_KEY` (required: patient files and backups are encrypted with it). **Keep a copy of `FILE_ENCRYPTION_KEY` somewhere safe off the server**: without it, encrypted scans and backups cannot be read. Encrypt files uploaded before the key existed with `npx tsx scripts/encrypt-existing-files.ts`. To restore an encrypted backup: `npx tsx scripts/decrypt-file.ts backup.dump plain.dump` then `pg_restore`.

Also encrypt the server disk (LUKS) so the database files are protected at rest (PDPA s.10).

`/etc/systemd/system/altusvera-api.service`:

```ini
[Unit]
Description=AltusVera Pharmacy API
After=network.target postgresql.service

[Service]
User=altusvera
WorkingDirectory=/opt/altusvera/backend
ExecStart=/usr/bin/node dist/server.js
Restart=on-failure
# hardening
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ReadWritePaths=/var/lib/altusvera /var/backups/altusvera
CapabilityBoundingSet=
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload && sudo systemctl enable --now altusvera-api
journalctl -u altusvera-api -f        # logs (JSON)
```

## 5. Frontends

```bash
cd frontend/erp && npm ci && npm run build     # → dist/
cd frontend/pos && npm ci && npm run build
sudo mkdir -p /var/www/erp /var/www/pos
sudo cp -r frontend/erp/dist/* /var/www/erp/ && sudo cp -r frontend/pos/dist/* /var/www/pos/
```

## 6. nginx with HTTPS

`/etc/nginx/sites-available/altusvera` (one block per app; shown for ERP, repeat for POS with its own hostname and root):

```nginx
server {
    listen 443 ssl http2;
    server_name erp.example.com;
    ssl_certificate     /etc/letsencrypt/live/erp.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/erp.example.com/privkey.pem;
    server_tokens off;
    client_max_body_size 45m;          # up to 4 photos for AI reading

    root /var/www/erp;
    location / { try_files $uri /index.html; }
    location ~ ^/(api|uploads)/ {
        proxy_pass http://127.0.0.1:8000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
server { listen 80; server_name erp.example.com; return 301 https://$host$request_uri; }
```

```bash
sudo apt install -y certbot python3-certbot-nginx && sudo certbot --nginx
sudo ln -s /etc/nginx/sites-available/altusvera /etc/nginx/sites-enabled/ && sudo nginx -t && sudo systemctl reload nginx
```

Build the frontends with `VITE_API_URL=https://erp.example.com` so scan links point at the server.

## 7. Firewall

```bash
sudo ufw default deny incoming && sudo ufw allow OpenSSH && sudo ufw allow 'Nginx Full' && sudo ufw enable
```

## 8. Backups

The System & Backup page writes `pg_dump` files to `BACKUP_DIR`. Also schedule a nightly one and copy it off the server:

```bash
echo '0 2 * * * altusvera pg_dump -Fc -d "$DATABASE_URL" -f /var/backups/altusvera/nightly-$(date +\%F).dump' | sudo tee /etc/cron.d/altusvera
```

## WhatsApp prescription inbox (Meta Cloud API)

Customers send prescription photos to the pharmacy's WhatsApp Business number; they appear in the POS under the **WhatsApp** chip. Until it is connected, the inbox runs in test mode (**Simulate a message**).

1. In [Meta Business Manager](https://business.facebook.com) verify the business, then in [developers.facebook.com](https://developers.facebook.com) create an app of type **Business** and add the **WhatsApp** product.
2. Add the pharmacy's phone number (it cannot stay logged into the normal WhatsApp app). Note the **Phone number ID**.
3. Create a **System User** with a permanent access token that has `whatsapp_business_messaging` and `whatsapp_business_management`.
4. In the app's **Settings > Basic**, copy the **App secret**. Make up a long random **verify token**.
5. Put them in `.env`: `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`, and set `WHATSAPP_TEST_MODE=false`. Restart the API.
6. In the WhatsApp product's **Configuration**, set the callback URL to `https://<your-server>/api/whatsapp/webhook`, enter the same verify token, and subscribe to the **messages** field. The server must be reachable over HTTPS (section 6).
7. In ERP > Data Protection > Processors, fill in the contract reference for **Meta (WhatsApp Business Platform)** after accepting Meta's data processing terms.

How it behaves:
- Every webhook is checked against Meta's signature; unsigned calls are refused. Photos are downloaded from Meta only, checked to be images/PDFs, and stored encrypted.
- Photos and messages from one customer within 10 minutes become one inbox item. Registered patients are linked by phone number.
- Each new prescription gets one automatic reply with a short privacy notice. **PRIVACY** returns the full notice; **STOP** deletes everything that customer sent.
- Free-text replies from the POS are allowed within 24 hours of the customer's last message (WhatsApp's rule; later messages need approved templates).
- Photos and message text are deleted after the AI-photo retention period (Data Protection > Settings).

## Data protection (PDPA)

See [docs/PDPA_Compliance_Report.md](docs/PDPA_Compliance_Report.md) and the ERP page **Data Protection (PDPA)**.

## Security built into the API

- httpOnly, SameSite=Strict session cookie (secure over HTTPS); JWT signed with issuer/audience checks
- Account lockout after 5 failed logins (15 min) and a 10-per-minute login rate limit per IP
- Role checks on every endpoint; password hashes never returned; managers cannot create or change administrators
- Uploads checked by file content (not the name), size-limited, and served only to signed-in staff
- Security headers (CSP, frame deny, nosniff, HSTS over HTTPS), no technology banner, no-store caching
- Audit log of every change, with passwords masked
- Settings validated at start-up; the server refuses to start with a missing or weak secret
