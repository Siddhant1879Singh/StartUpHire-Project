# StartUpHire (Gignite)

A full-stack two-sided startup-to-student micro-internship marketplace built with **Node.js, Express, MongoDB/Mongoose, Passport.js, and EJS**, featuring an **HMAC-SHA256 signed escrow payment gateway**, threaded gig messaging, deliverable submissions, two-way ratings, role-based access control, and a **37-check automated simulation & load-benchmark suite** over **1,200+ seeded gigs**.

## Key Features

- **Dual-Role Auth & RBAC:** Separate Startup and Student portals using Passport.js (`passport-local-mongoose`), `express-session` (`httpOnly`, `sameSite: lax`), `isLoggedIn`, `isOwner`, `isStartup`, and `isStudent` middleware.
- **Escrow Payment Gateway (`utils/paymentGateway.js` & `routes/payments.js`):**
  - Order creation with **idempotency keys** (`POST /payments/orders`).
  - Sandbox checkout supporting `upi`, `card` (use last 4 digits `0000` to simulate declines), `netbanking`, and `wallet`.
  - **HMAC-SHA256** payment and webhook signature verification using `crypto.timingSafeEqual`.
  - **5% platform fee split** (`gross` / `platformFee` / `netPayout`).
  - Full escrow lifecycle: `created` → `escrow_held` → `released` (updates student `totalEarned` & startup `totalSpent`) or `refunded` / `failed` / `disputed` with printable receipts & audit logs.
  - Ready for live `razorpay` / `stripe` environment flags via `.env`.
- **Marketplace Lifecycle:**
  - Full-text search, skill/status/budget filtering, sorting, and pagination on `/gigs` and `/api/gigs`.
  - Duplicate-safe applications enforced at both app layer and MongoDB unique compound index (`{ gigId: 1, studentId: 1 }`).
  - Application state workflow (`pending` → `shortlisted` → `accepted` / `rejected`), auto-assigning the gig and rejecting competing pending applications on acceptance.
  - Deliverable submissions (Multer with Cloudinary or local `/uploads` fallback) with `submitted` → `revision_requested` → `approved` flow.
  - Two-way reviews (`1–5` stars) with aggregation-backed `averageRating` recalculation.
  - Gig-scoped threaded messaging inbox with read/unread tracking.
- **MongoDB Indexing:** Compound indexes across `Gig`, `Application`, `Submission`, `Review`, `Message`, and `Payment`, plus full-text index on `Gig` (`title`, `description`).

## Quick Start

```bash
npm install
cp .env.example .env   # configure MONGO_URI / SESSION_SECRET if needed
npm run seed           # seeds 1,200 gigs, 80 startups, 220 students, 6,700+ linked docs
npm start              # starts server at http://localhost:3000
```

**Demo accounts after `npm run seed`:**
- Startup: `startup_1` / `Password123!`
- Student: `student_1` / `Password123!`

## Running the 37 Simulations & Benchmarks

Make sure MongoDB is running locally on `MONGO_URI` (default `mongodb://127.0.0.1:27017/SUHire`), then run:

```bash
npm run simulate
```

Latest verified results (Node.js `v22.12.0`, MongoDB `8.0`, saved in `simulation-report.json`):

- **Seed Scale (`4,097 ms`):** `1,200` gigs, `80` startups, `220` students, `3,015` applications, `520` submissions, `524` reviews, `650` messages, `556` escrow payments (`6,765` linked documents + `300` users)
- **Simulation Suite:** **37 / 37 PASSED, 0 FAILED**
- **Escrow GMV (Seeded Ledger):** `INR 7,475,100` gross volume, `INR 172,140` released platform fees (aggregated in `5.44 ms`)
- **Index Benchmark (`Gig` query):** `COLLSCAN` **1,202 docs** (`2 ms`) → `IXSCAN` **119 docs** (`1 ms`, **-90.1% docs examined**)
- **Concurrent HTTP Load Tests (0% errors across 280 requests):**
  - `GET /api/gigs?skill=React&status=open&page=1&limit=20` (120 req, 25 conc): **99 req/s**, p50 `228.94 ms`, p95 `329.84 ms`, p99 `398.97 ms`
  - `GET /api/stats` (100 req, 25 conc): **86.2 req/s**, p50 `272.55 ms`, p95 `421.54 ms`, p99 `439.93 ms`
  - `GET /gigs?page=1` SSR HTML (60 req, 15 conc): **53.3 req/s**, p50 `264.59 ms`, p95 `318.51 ms`, p99 `320.63 ms`
