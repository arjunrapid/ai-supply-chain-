# Entwine: know your future, together

**Entwine** is a private, consent-first web app for couples in New York City who are getting serious. Each partner gets
tested (at a NYC hospital, or by uploading a report they already have), the two link accounts anonymously, and **only
when both consent** do they see their couple results: shared genetic risks for future children, sexual-health status,
and doctor-recommended next steps.

> "Two strands. One future." The name and logo come from the two strands of DNA entwined into a heart.

## Quick start

```bash
npm install
npm start            # http://localhost:3000
npm test             # 62 tests: matching engine, end-to-end flows, email, doctor links, two-step sign-in
```

Requires Node.js 22.5+ (uses the built-in `node:sqlite`; no database server needed). On first run it creates
`data/` (database, encryption key, encrypted uploads) and fills it with demo accounts:

| Login | Password | What you'll see |
|---|---|---|
| `maya@entwine.test` | `entwine-demo` | Linked couple, both consented: full results (shared cystic fibrosis gene, Rh difference, coverage gap) |
| `daniel@entwine.test` | `entwine-demo` | Maya's partner. Can open Maya's full report because she chose to share it |
| `jordan@entwine.test` | `entwine-demo` | New member with a pending hospital booking. Link with pair code `DEMO-2026` |
| `sam@entwine.test` | `entwine-demo` | Owner of pair code `DEMO-2026` (sickle cell carrier) |
| `lab.nyu@entwine.test` | `entwine-staff` | NYU lab portal: confirm Jordan's booking and release verified results |

Every testing location has a lab login: `lab.<id>@entwine.test` (ids in `src/catalog.js`). Reset the demo with
`npm run seed`. Demo accounts are created only outside production: set `ENTWINE_SEED=off` to start with an empty
database and hide the demo box on the sign-in page (or `ENTWINE_SEED=on` to force them on).

**Emails in development.** Without `SMTP_URL`, every email (verification, password reset, notifications) lands in the
dev outbox at <http://localhost:3000/dev/outbox> so you can click the links. The outbox doesn't exist in production.

## How it works

1. **Anonymous account.** Members pick an alias; partners only ever see the alias. Sex at birth and date of birth are
   collected only because they change the genetic and pregnancy maths. Sign-up requires a "serious relationship" pledge.
2. **Get tested.** Book at one of 12 NYC hospitals or clinics (with estimated prices), or upload a PDF/photo and enter
   the results. Hospital results arrive through the **lab portal** and carry a *Lab-verified* badge; uploads are marked
   *Self-reported*.
3. **Link.** Each member has a private pair code. One person sends a request and the other accepts. One partner at a
   time; linking alone shares nothing.
4. **Double consent.** Each person sets three switches: couple results (required), STI panel, full report. Results
   unlock only when both have consented. Either person can withdraw or end the link, and access stops immediately.
5. **Results.** A verdict (*No shared risks* / *A few things worth discussing* / *Talk to a specialist together*),
   each finding with the chance per pregnancy, next steps, and which NYC specialist to see.
6. **Share with a doctor.** Either partner can make a read-only link for a doctor or genetic counselor. It only works
   after **the other partner approves** it, lasts 14 days, and can be turned off by either of them at any time. Every
   time the doctor opens it shows in both partners' access logs. Withdrawing consent or ending the link turns off all
   doctor links at once.

## What the matching engine checks (`src/compat.js`)

- **Recessive genes** (cystic fibrosis, SMA, sickle cell, thalassemias, Tay-Sachs, Gaucher, Canavan, PKU, GJB2 hearing
  loss and more), matched **by gene**, so a sickle cell carrier plus a beta-thalassemia carrier (both *HBB*) is caught.
  Carrier × carrier = 25% affected per pregnancy; affected × carrier = 50%.
- **Coverage gaps:** one partner carries a gene the other was never screened for, with the exact test that closes it.
- **X-linked** (Fragile X, Duchenne, hemophilia A, G6PD): a carrier mother matters whatever the father's genes are.
- **Chromosomes:** Robertsonian translocations involving chromosome 21 (the inherited form of Down syndrome) and other
  balanced rearrangements.
- **Rh factor:** Rh-negative mother with an Rh-positive partner (preventable with Rh immune globulin).
- **Down syndrome by maternal age:** shown honestly as age-related, **not** inherited and not a "mismatch". About 95% of
  cases are a random extra chromosome 21, so no pre-pregnancy couple test can rule it out. It's detected by screening
  during pregnancy.
- **STI panel** (HIV, syphilis, chlamydia, gonorrhea, trichomoniasis, hepatitis B/C, HSV-2) with current treatment
  guidance (for example, U=U for HIV), retest reminders for panels older than 90 days, and a reassurance when both are clear.
- **Same-sex couples:** combined-offspring genetics don't apply, so each partner's results are shown for donor matching.

Entwine never scores a relationship or tells anyone whom to date. A shared carrier gene comes with options (IVF with
PGT-M, prenatal diagnosis, donors), not a verdict.

## Privacy & security

- Report contents and uploaded files are **encrypted at rest** with AES-256-GCM (`src/security.js`). The key comes from
  `ENTWINE_DATA_KEY` (64 hex chars) or a key file generated on first run, stored with 0600 permissions.
- Passwords are hashed with scrypt. Sign-in takes the same time for unknown emails, sign-in attempts are rate-limited,
  and session cookies are HttpOnly + SameSite.
- **Email verification** is required before linking with a partner. **Password reset** links are single-use, expire
  after an hour, and sign the account out everywhere. "Forgot password" gives the same answer whether or not the
  email has an account.
- **Two-step sign-in** (optional, under Account → Security) with any authenticator app (TOTP, RFC 6238), plus 8
  single-use recovery codes. Codes can't be reused, and five wrong codes end the attempt. Lab staff can turn it on too.
- **Emails never contain health information.** Notifications only say that something happened ("your partner
  consented", "results are ready") and link back to the site. Members can turn update emails off.
- CSRF tokens on every form; strict Content-Security-Policy (no inline scripts or styles, no third-party anything).
- Uploads are checked by their real file content (PDF/PNG/JPEG only, 10 MB max) and served back in a sandbox.
- Labs see booking code, alias, sex and DOB, never email. Staff can only touch their own hospital's bookings.
- **Access log:** members see every time their partner viewed their results or report, or a lab delivered results.
- **Delete account** removes the user, reports, files, bookings, links and consent.

## NYC testing directory

`src/catalog.js` lists real NYC institutions that offer these services (NYU Langone, Mount Sinai, NYP/Columbia,
NYP/Weill Cornell, Lenox Hill, Bellevue, Montefiore, Maimonides, NYP Queens, Staten Island University Hospital, the NYC
Health Dept. Chelsea Sexual Health Clinic, Planned Parenthood Manhattan). **Entwine has no affiliation with them.** They
are labelled as *prospective partners*, and all prices are estimated self-pay ranges to confirm with each provider.
Booking in the app creates a request in the (simulated) lab portal; it doesn't book a real appointment.

## Project layout

```
server.js               entry point
api/index.js, vercel.json  Vercel entry point and settings
netlify/server/, netlify.toml  Netlify entry point and settings
Dockerfile              production container
src/app.js              Express app: security headers, sessions, CSRF, routing
src/compat.js           couple compatibility engine (pure functions)
src/catalog.js          conditions, STIs, hospitals, packages, plans
src/store.js            data access: users, reports, links, consent, bookings, access log
src/security.js         encryption, password hashing, tokens
src/totp.js             authenticator-app codes and recovery codes
src/mailer.js           email (SMTP, or the dev outbox) and privacy-safe notifications
src/routes/             public, auth (sign-up, email, reset), security (two-step), member,
                        couple (partner/consent/results/doctor links), staff (lab portal)
src/seed.js             demo data
src/admin.js            command-line admin (lab logins)
views/                  EJS templates (server-rendered; works without JavaScript)
public/                 CSS, logo, tiny progressive-enhancement script
test/                   node:test suites
```

## Running it for real

Everything is configured with environment variables; `.env.example` lists them all.

| Variable | What it does |
|---|---|
| `NODE_ENV=production` | Secure cookies, no dev outbox, no demo accounts. |
| `ENTWINE_BASE_URL` | Public address, e.g. `https://entwine.example`. **Required in production**: email links are built from it, never from the request. |
| `ENTWINE_DATA_KEY` | 64 hex characters that encrypt reports, uploads and two-step secrets. Keep it in a secret manager; without it the data can't be read. |
| `ENTWINE_DATA_DIR` | Where the database and encrypted uploads live. Put it on a persistent, backed-up disk. |
| `SMTP_URL`, `MAIL_FROM` | Outgoing email, e.g. `smtps://user:pass@smtp.example.com:465`. |
| `ENTWINE_SEED` | `on`/`off` for demo accounts. Defaults to off in production (on for a preview). |
| `ENTWINE_PREVIEW` | `on` shows a "Preview site, data resets" notice on every page. Defaults to on when running on Vercel. |
| `PORT` | Defaults to 3000. |

**With Docker:**

```bash
cp .env.example .env        # then fill it in
docker build -t entwine .
docker run -d -p 3000:3000 --env-file .env -v entwine-data:/app/data entwine
```

The container runs as a non-root user, stores data in the `/app/data` volume, and reports its health at `/healthz`.
Put it behind HTTPS (any load balancer or reverse proxy); secure cookies won't work over plain HTTP. It runs as a
single instance because the database is SQLite.

**On Vercel (preview):** the repository is ready to import as it is (`vercel.json` and `api/index.js`).

1. Go to <https://vercel.com/new>, sign in with GitHub, and pick this repository under *Import Git Repository*.
2. Name the project (for example `entwine-nyc`), leave every build setting as it is, and click **Deploy**.
3. Open `https://<project-name>.vercel.app`. Every push to the branch redeploys it.

Vercel functions have no permanent disk: the database lives in `/tmp`, which is wiped whenever Vercel starts a new
instance. So on Vercel Entwine runs as a **preview**: a notice on every page says data resets, demo accounts are created
on each start, and since there's no email server each member can read the emails sent to them at `/preview/inbox`.
Uploads are capped at 4 MB (Vercel's request limit). To keep real data on Vercel, the storage layer needs to move to a
hosted database (for example Postgres from Vercel's Storage tab); the Docker image on a host with a persistent disk
needs no changes.

**On Netlify (preview):** `netlify.toml` and `netlify/server/index.mjs` run the Express app on Netlify Server
(Node 24). Static files come from the CDN and every other request goes to the app. Like Vercel, Netlify keeps no files
between instances (the server stops after 5 idle minutes and `/tmp` is wiped), so it runs as the same labelled preview.
Set `ENTWINE_BASE_URL` (e.g. `https://entwine-nyc.netlify.app`) in the project's environment variables, scoped to Functions.

**Lab logins.** In production there are no demo lab accounts. Create one per hospital contact:

```bash
npm run admin -- hospitals                         # list hospital ids
npm run admin -- add-staff nyu lab.lead@nyulangone.example
npm run admin -- list-staff
npm run admin -- remove-staff lab.lead@nyulangone.example
```

It prints a one-time password. In Docker, run it inside the container: `docker exec -it <container> node src/admin.js add-staff ...`.

## Before a real launch

This is a working prototype, not a production medical service. Before real patients use it:

- **Regulation:** HIPAA (business associate agreements with each hospital), New York Civil Rights Law §79-l (written
  informed consent and confidentiality for genetic tests), and New York's rules for clinical labs and ordering
  providers. New York is one of the strictest states for direct-to-consumer testing, which is one reason to work
  through hospital partners.
- **Integrations:** real result delivery from partner labs (HL7/FHIR) instead of manual entry, and genetic-counselor
  scheduling.
- **Accounts:** optional ID verification for "serious" members; making two-step sign-in mandatory for lab staff.
- **Infrastructure:** managed key storage (KMS) with key rotation, Postgres, backups, audit-log retention, a penetration test.
- **Prior art worth studying:** Dor Yeshorim, a New York-based anonymous premarital carrier-screening program that
  reports only "compatible / not compatible", in the same spirit as Entwine's minimum-disclosure couple results.
