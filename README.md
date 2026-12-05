# AltusVera Pharmacy Management System

## Architecture

| Layer | Technology | Purpose |
|---|---|---|
| API | Node.js 20+ · TypeScript · Express | Business logic, database access, cookie/JWT auth |
| ERP | React 18 + Vite + TypeScript | Web-based inventory & management dashboard |
| POS UI | React 18 + Vite + TypeScript | Point-of-sale interface |
| POS Desktop | Electron.js | Desktop shell hosting the React POS |
| Database | PostgreSQL 16+ | Primary data store |

## Project Structure

```
├── backend/              # Node.js API (port 8000)
│   ├── src/
│   │   ├── routes/       # HTTP endpoints (one file per area)
│   │   ├── domain/       # Batch stock (FIFO), dispensing maths, shift totals
│   │   ├── db/           # Knex connection, migrations, first-run seed
│   │   ├── ocr/          # AI reading of prescriptions and supplier invoices
│   │   └── lib/          # Auth, audit log, uploads, JSON shapes
│   ├── tests/            # Vitest + Supertest integration tests (own *_test database)
│   ├── scripts/          # One-time SQL Server → PostgreSQL import, parity check
│   ├── uploads/          # Prescription scans, AI photos (runtime, not committed)
│   └── private-uploads/  # Bill prescription copies (runtime, not committed)
├── frontend/
│   ├── erp/              # React ERP (port 5121)
│   ├── pos/              # React POS (port 5120)
│   └── pos-desktop/      # Electron shell for POS
├── docs/
└── scripts/              # Windows startup batch scripts
```

## Getting Started (development)

### 1. Database

Install PostgreSQL, then create the app's own role and database (run as the `postgres` superuser):

```sql
CREATE ROLE altusvera_app LOGIN PASSWORD 'choose-a-strong-password';
CREATE DATABASE altusvera OWNER altusvera_app;
```

Tables are created automatically when the API starts.

### 2. Configure the API

```bat
cd backend
copy .env.example .env
```

Edit `backend\.env`: set `DATABASE_URL`, a random `JWT_SECRET` (32+ characters), `ALLOWED_ORIGINS=http://localhost:5120,http://localhost:5121`, `NODE_ENV=development`, `TRUST_PROXY=0`, and local folders for uploads/backups. See the comments in `.env.example`.

### 3. Install dependencies (first run)

```bat
cd backend && npm install
cd frontend\erp && npm install
cd frontend\pos && npm install
cd frontend\pos-desktop && npm install
```

### 4. Run everything

```bat
start-all.bat
```

| Service | Command | URL |
|---|---|---|
| API | `npm run dev` (in `backend`) | http://localhost:8000 |
| ERP | `npm run dev` | http://localhost:5121 |
| POS React | `npm run dev` | http://localhost:5120 |
| POS Desktop | `npm run electron` | Electron window |

Or start each individually using the scripts in `scripts/`.

### 5. Default login credentials

Created automatically the first time the API starts on an empty database:

| Username | Password | Role |
|---|---|---|
| `admin` | `Admin@123` | System Administrator |
| `pharmacist` | `Pharm@123` | Pharmacist |
| `stockmgr` | `Stock@123` | Stock Manager |
| `manager` | `Manager@123` | Pharmacy Manager |

Change these passwords before going live.

## Tests

```bat
cd backend
npm test
```

Tests run against a separate database named `<your database>_test` (for example `altusvera_test`), which they empty and refill on each run. Create it once with `createdb -O altusvera_app altusvera_test`. They refuse to run against any database whose name does not end in `_test`.

## Moving data from the old SQL Server system

One time only, into an empty PostgreSQL database:

```bat
cd backend
set MSSQL_URL=Server=localhost;Port=1433;Database=epharmacy;User Id=...;Password=...;TrustServerCertificate=True
npm run import:sqlserver
```

The import refuses to run if PostgreSQL already holds data, and checks row counts afterwards. Copy the old `uploads` and `private-uploads` folders into the folders named in `.env`.

## Production (Linux)

See [STARTUP.md](STARTUP.md) for a hardened Linux server setup (systemd, nginx with HTTPS, firewall, backups).
