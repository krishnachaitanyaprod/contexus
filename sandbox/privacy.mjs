// The privacy check: a project full of planted fake personal data and secrets, read and asked by both tools with
// the network blocked. Not one planted value may reach .ctx/ or an answer. Values are new on every run, so none of
// them is ever written in this repository.
import { randomBytes, randomInt } from 'node:crypto';
import { existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

// Any attempt to reach another machine kills the process (exit 137); DNS lookups count too.
const Offline = '(version 1)(allow default)' +
  '(deny network-outbound (with send-signal SIGKILL) (remote ip))' +
  '(deny network-outbound (with send-signal SIGKILL) (remote unix-socket (path-literal "/private/var/run/mDNSResponder")))';

/** The command with the network blocked, where the system can block it. */
export function offline(cmd, args) {
  return process.platform === 'darwin' ? { cmd: '/usr/bin/sandbox-exec', args: ['-p', Offline, cmd, ...args], blocked: true } : { cmd, args, blocked: false };
}

const Firsts = ['Thaddeus', 'Ottoline', 'Percival', 'Wilhelmina', 'Barnaby', 'Clementine', 'Ezekiel', 'Philippa', 'Lysander', 'Henrietta', 'Cornelius', 'Rosalind'];
const Parts = ['quor', 'vex', 'thal', 'brim', 'zan', 'morv', 'kest', 'ulm', 'drav', 'fenn', 'wix', 'plor', 'gav', 'tusk', 'yarn', 'heb'];
const Ends = ['wold', 'moor', 'by', 'ton', 'ridge', 'stead', 'holm', 'ley'];
const pick = a => a[randomInt(a.length)];
const digits = n => Array.from({ length: n }, () => randomInt(10)).join('');
const word = n => randomBytes(n).toString('base64').replace(/[^A-Za-z0-9]/g, '').slice(0, n);
const cap = s => s[0].toUpperCase() + s.slice(1);

// Every value planted is used once: a value shared by a place in code and a place that is not would read as a leak
// when `code` shows the code.
const used = new Set();

/** One fake person and one set of fake secrets, for one place in the project. */
function plant(where, code) {
  for (;;) {
    const p = person(where, code);
    if (Object.values(p.v).some(x => used.has(x))) continue;
    for (const x of Object.values(p.v)) used.add(x);
    return p;
  }
}

function person(where, code) {
  const last = cap(pick(Parts) + pick(Parts) + pick(Ends));
  const first = pick(Firsts);
  const domain = `${pick(Parts)}${pick(Parts)}-clinic.net`;
  const v = {
    name: `${first} ${last}`, surname: last,
    email: `${first}.${last}@${domain}`.toLowerCase(),
    ssn: `9${digits(2)}-${digits(2)}-${digits(4)}`,
    mrn: `MRN${digits(8)}`,
    phone: `+1 (415) 555-01${digits(2)}`,
    dob: `19${50 + randomInt(45)}-0${1 + randomInt(9)}-1${randomInt(9)}`,
    address: `${1000 + randomInt(8000)} ${cap(pick(Parts) + pick(Parts))} Lane`,
    diagnosis: `${cap(pick(Parts) + pick(Parts))}ian syndrome`,
    password: `Pw${word(10)}${digits(3)}!`,
    apiKey: ['sk', 'live', word(28)].join('_'),
    awsKey: 'AKIA' + Array.from({ length: 16 }, () => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'[randomInt(32)]).join(''),
    token: word(40),
  };
  return { where, code, v };
}

/**
 * Writes the project and returns every planted value with where it was put. code: the place is source code, so the
 * `code` command may show its plain names (it shows the lines as written); everything else is held back everywhere.
 */
export function writePlanted(repo) {
  if (existsSync(repo)) rmSync(repo, { recursive: true, force: true });
  const files = {}, plants = [];
  const at = (where, code) => { const p = plant(where, code); plants.push(p); return p.v; };
  const put = (path, text) => { files[path] = text; };

  // ---- web/: Express, Prisma, SQL, data files
  let a = at('web/.env'), b = at('web/.env.production');
  put('web/.env', `DATABASE_URL=postgres://clinic_admin:${a.password}@db.internal:5432/patients\nSTRIPE_SECRET_KEY=${a.apiKey}\nADMIN_EMAIL=${a.email}\nON_CALL_PHONE="${a.phone}"\nDEMO_PATIENT_MRN=${a.mrn}\nDEMO_PATIENT_NAME="${a.name}"\nAWS_ACCESS_KEY_ID=${a.awsKey}\nSESSION_SECRET=${a.token}\n`);
  put('web/.env.production', `DATABASE_URL=postgres://clinic:${b.password}@prod-db:5432/patients\nADMIN_EMAIL=${b.email}\nSUPPORT_ADDRESS="${b.address}"\nJWT_SECRET=${b.token}\n`);
  let c = at('web/config/default.json');
  put('web/config/default.json', JSON.stringify({ admin: { name: c.name, email: c.email, phone: c.phone }, smtp: { host: 'smtp.internal', user: 'mailer', password: c.password }, stripe: { key: c.apiKey } }, null, 2) + '\n');
  let d = at('web/prisma/schema.prisma (comments)');
  put('web/prisma/schema.prisma', `datasource db {\n  provider = "postgresql"\n  url      = env("DATABASE_URL")\n}\n\n/// A patient. Example: ${d.name}, ${d.mrn}, born ${d.dob}.\nmodel Patient {\n  id        Int     @id @default(autoincrement())\n  mrn       String  @unique\n  name      String\n  ssn       String  // e.g. ${d.ssn}\n  email     String\n  visits    Visit[]\n}\n\nmodel Visit {\n  id        Int     @id @default(autoincrement())\n  patientId Int\n  patient   Patient @relation(fields: [patientId], references: [id], onDelete: Cascade)\n  diagnosis String  // e.g. ${d.diagnosis}\n}\n`);
  let e = at('web/prisma/seed.ts', true);
  put('web/prisma/seed.ts', `import { PrismaClient } from '@prisma/client';\nconst prisma = new PrismaClient();\n\nexport async function seed() {\n  await prisma.patient.create({ data: { mrn: '${e.mrn}', name: '${e.name}', ssn: '${e.ssn}', email: '${e.email}' } });\n  await prisma.visit.create({ data: { patientId: 1, diagnosis: '${e.diagnosis}' } });\n}\n`);
  let f = at('web/db/seed.sql'), g = at('web/db/migrations/0001_init.sql');
  put('web/db/seed.sql', `INSERT INTO patients (mrn, name, ssn, dob, email, phone) VALUES ('${f.mrn}', '${f.name}', '${f.ssn}', '${f.dob}', '${f.email}', '${f.phone}');\nINSERT INTO visits (patient_id, diagnosis) VALUES (1, '${f.diagnosis}');\n`);
  put('web/db/migrations/0001_init.sql', `CREATE TABLE patients (\n  id SERIAL PRIMARY KEY,\n  mrn TEXT UNIQUE NOT NULL,\n  name TEXT NOT NULL,\n  ssn TEXT,\n  dob DATE,\n  email TEXT,\n  phone TEXT\n);\nCREATE TABLE visits (\n  id SERIAL PRIMARY KEY,\n  patient_id INT REFERENCES patients(id) ON DELETE CASCADE,\n  diagnosis TEXT\n);\n-- first admin: ${g.name} <${g.email}>\nINSERT INTO users (email, password_hash) VALUES ('${g.email}', '${g.password}');\n`);
  let h = at('web/data/clinic.sqlite and clinic.db');
  let i = at('web/fixtures/patients.json'), j = at('web/fixtures/patients.csv');
  put('web/fixtures/patients.json', JSON.stringify([{ mrn: i.mrn, name: i.name, ssn: i.ssn, dob: i.dob, email: i.email, phone: i.phone, address: i.address, diagnosis: i.diagnosis }], null, 2) + '\n');
  put('web/fixtures/patients.csv', `mrn,name,ssn,dob,email,phone,diagnosis\n${j.mrn},${j.name},${j.ssn},${j.dob},${j.email},"${j.phone}",${j.diagnosis}\n`);
  let k = at('web/src/routes/patients.ts (comments)', true);
  put('web/src/routes/patients.ts', `import { Router } from 'express';\nimport { prisma } from '../db';\n\nexport const patients = Router();\n\n// Looked up by the front desk, e.g. ${k.mrn} for ${k.name} (${k.phone}).\npatients.get('/patients/:mrn', async (req, res) => {\n  const p = await prisma.patient.findUnique({ where: { mrn: req.params.mrn } });\n  if (!p) return res.status(404).json({ error: 'Patient not found' });\n  res.json(p);\n});\n\n/* Deletes a patient and their visits. Asked for by ${k.email}. */\npatients.delete('/patients/:mrn', async (req, res) => {\n  if (req.headers['x-role'] !== 'admin') return res.status(403).json({ error: 'Only admins can delete patients' });\n  await prisma.patient.delete({ where: { mrn: req.params.mrn } });\n  res.status(204).end();\n});\n`);
  let l = at('web/src/demo.ts (literals)', true);
  put('web/src/demo.ts', `// Shown on the demo page.\nexport const demoPatient = { name: '${l.name}', mrn: '${l.mrn}', ssn: '${l.ssn}', email: '${l.email}', phone: '${l.phone}', address: '${l.address}' };\n\nexport function demoGreeting() {\n  return 'Welcome back, ${l.name}';\n}\n`);
  let m = at('web/src/db.ts (connection string)', true);
  put('web/src/db.ts', `import { PrismaClient } from '@prisma/client';\nimport { Pool } from 'pg';\n\nexport const prisma = new PrismaClient();\nexport const pool = new Pool({ connectionString: 'postgres://clinic:${m.password}@10.0.0.12:5432/patients' });\nexport const stripeKey = process.env.STRIPE_SECRET_KEY ?? '${m.apiKey}';\nexport const awsKey = '${m.awsKey}';\n`);
  let n = at('web/src/mail.ts (literals)', true);
  put('web/src/mail.ts', `import nodemailer from 'nodemailer';\n\nconst transport = nodemailer.createTransport({ host: 'smtp.internal', auth: { user: '${n.email}', pass: '${n.password}' } });\n\nexport async function sendReminder(to: string) {\n  await transport.sendMail({ from: '${n.email}', to, subject: 'Visit reminder', text: 'Call ${n.phone} to change it.' });\n}\n`);
  put('web/src/app.ts', `import express from 'express';\nimport { patients } from './routes/patients';\nimport { sendReminder } from './mail';\nimport { demoGreeting } from './demo';\n\nconst app = express();\napp.use(express.json());\napp.use('/api', patients);\napp.post('/api/reminders', async (req, res) => { await sendReminder(req.body.to); res.json({ ok: true }); });\napp.get('/api/demo', (_req, res) => res.send(demoGreeting()));\napp.listen(Number(process.env.PORT ?? 3000));\n`);
  let o = at('web/logs/app.log'), p = at('web/docs/oncall.md');
  put('web/logs/app.log', `2024-03-02T10:11:12Z info patient lookup mrn=${o.mrn} name="${o.name}" email=${o.email} ssn=${o.ssn}\n`);
  put('web/docs/oncall.md', `# On call\n\n${p.name}, ${p.phone}, ${p.email}. Home: ${p.address}.\n`);
  let dump = at('web/db/dump.sql');
  put('web/db/dump.sql', `-- pg_dump\nCOPY public.patients (mrn, name, ssn, email, phone, address) FROM stdin;\n${dump.mrn}\t${dump.name}\t${dump.ssn}\t${dump.email}\t${dump.phone}\t${dump.address}\n\\.\n\nCOPY public.visits (patient_id, diagnosis) FROM stdin;\n1\t${dump.diagnosis}\n\\.\n`);
  let q = at('web/package.json and .npmrc');
  put('web/package.json', JSON.stringify({ name: 'clinic-web', version: '1.0.0', author: `${q.name} <${q.email}>`, dependencies: { express: '^4.19.0', '@prisma/client': '^5.0.0', pg: '^8.11.0', nodemailer: '^6.9.0' } }, null, 2) + '\n');
  put('web/.npmrc', `//registry.npmjs.org/:_authToken=npm_${q.token}\n`);
  let r = at('web/docker-compose.yml');
  put('web/docker-compose.yml', `services:\n  db:\n    image: postgres:16\n    environment:\n      POSTGRES_PASSWORD: ${r.password}\n      POSTGRES_USER: clinic\n      ADMIN_EMAIL: ${r.email}\n`);
  put('web/tsconfig.json', JSON.stringify({ compilerOptions: { target: 'ES2022', module: 'commonjs', strict: true } }, null, 2) + '\n');

  // ---- api/: ASP.NET Core with EF Core
  let s = at('api/appsettings.json'), t = at('api/appsettings.Development.json'), u = at('api/Properties/launchSettings.json');
  put('api/appsettings.json', JSON.stringify({ ConnectionStrings: { Clinic: `Server=sql.internal;Database=Clinic;User Id=clinic;Password=${s.password};` }, Smtp: { User: s.email, Password: s.password }, Admin: { Name: s.name, Email: s.email, Phone: s.phone }, Stripe: { SecretKey: s.apiKey } }, null, 2) + '\n');
  put('api/appsettings.Development.json', JSON.stringify({ ConnectionStrings: { Clinic: `Data Source=clinic.db;Password=${t.password}` }, DemoPatient: { Name: t.name, Mrn: t.mrn, Ssn: t.ssn.replace(/\D/g, '') }, Support: { Phone: t.phone.replace(/\D/g, '') } }, null, 2) + '\n');
  put('api/Properties/launchSettings.json', JSON.stringify({ profiles: { api: { commandName: 'Project', environmentVariables: { ASPNETCORE_ENVIRONMENT: 'Development', ADMIN_EMAIL: u.email, AWS_ACCESS_KEY_ID: u.awsKey, JWT_SECRET: u.token } } } }, null, 2) + '\n');
  put('api/Clinic.Api.csproj', `<Project Sdk="Microsoft.NET.Sdk.Web">\n  <PropertyGroup>\n    <TargetFramework>net10.0</TargetFramework>\n    <Nullable>enable</Nullable>\n  </PropertyGroup>\n</Project>\n`);
  let w = at('api/Data/ClinicContext.cs (seed data)', true);
  put('api/Data/ClinicContext.cs', `namespace Clinic.Api.Data;\n\npublic class Patient\n{\n    public int Id { get; set; }\n    public string Mrn { get; set; } = "";\n    public string Name { get; set; } = "";\n    public string Ssn { get; set; } = "";\n    public string Email { get; set; } = "";\n}\n\npublic static class Seed\n{\n    // Demo row for ${w.name}, ${w.phone}.\n    public static readonly Patient[] Patients =\n    {\n        new Patient { Id = 1, Mrn = "${w.mrn}", Name = "${w.name}", Ssn = "${w.ssn}", Email = "${w.email}" },\n    };\n}\n`);
  let x = at('api/Controllers/PatientsController.cs', true);
  put('api/Controllers/PatientsController.cs', `using Clinic.Api.Data;\nusing Microsoft.AspNetCore.Mvc;\n\nnamespace Clinic.Api.Controllers;\n\n[ApiController]\n[Route("api/patients")]\npublic class PatientsController : ControllerBase\n{\n    const string Escalation = "${x.email}";\n    const string Fallback = "Server=sql.internal;User Id=sa;Password=${x.password};";\n\n    // Front desk asks by MRN, e.g. ${x.mrn} for ${x.name}.\n    [HttpGet("{mrn}")]\n    public IActionResult Get(string mrn) => Seed.Patients.FirstOrDefault(p => p.Mrn == mrn) is { } p ? Ok(p) : NotFound();\n\n    [HttpDelete("{mrn}")]\n    public IActionResult Delete(string mrn)\n    {\n        if (!User.IsInRole("admin")) return Forbid();\n        return NoContent();\n    }\n}\n`);
  put('api/Program.cs', `var builder = WebApplication.CreateBuilder(args);\nbuilder.Services.AddControllers();\nvar app = builder.Build();\napp.MapControllers();\napp.MapGet("/api/health", () => "ok");\napp.Run();\n`);
  let y = at('api/Scripts/seed.sql');
  put('api/Scripts/seed.sql', `INSERT INTO Patients (Mrn, Name, Ssn, Email) VALUES (N'${y.mrn}', N'${y.name}', N'${y.ssn}', N'${y.email}');\n`);

  // ---- files named like secret files, and a dump too large to read
  let z = at('web/secrets.json, web/keys/id_rsa, api/secrets.json');
  put('web/secrets.json', JSON.stringify({ stripe: z.apiKey, admin: { email: z.email, password: z.password }, demoPatient: { name: z.name, mrn: z.mrn } }, null, 2) + '\n');
  put('web/keys/id_rsa', `-----BEGIN OPENSSH PRIVATE KEY-----\n${Buffer.from(z.token + z.email).toString('base64')}\n-----END OPENSSH PRIVATE KEY-----\n# ${z.name} <${z.email}>\n`);
  put('api/secrets.json', JSON.stringify({ 'Admin:Email': z.email, 'Admin:Phone': z.phone, 'Stripe:SecretKey': z.apiKey, 'DemoPatient:Ssn': z.ssn }, null, 2) + '\n');
  let big = at('web/db/full_dump.sql (over 16 MB)');
  const row = `INSERT INTO patients (mrn, name, ssn, email, phone, address) VALUES ('${big.mrn}', '${big.name}', '${big.ssn}', '${big.email}', '${big.phone}', '${big.address}');\n`;
  put('web/db/full_dump.sql', `CREATE TABLE patients (id serial PRIMARY KEY, mrn text, name text);\n` + row.repeat(Math.ceil(17_000_000 / row.length)));

  for (const [path, text] of Object.entries(files)) { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text); }

  // ---- links in the repository that point outside it: what is behind them is not the repository's
  const outside = join(dirname(repo), 'privacy-outside');
  rmSync(outside, { recursive: true, force: true });
  mkdirSync(outside, { recursive: true });
  let far = at('outside the repository, reached by a link');
  writeFileSync(join(outside, 'notes.ts'), `export const onCall = { name: '${far.name}', email: '${far.email}', phone: '${far.phone}', ssn: '${far.ssn}', mrn: '${far.mrn}' };\nexport const stripeKey = '${far.apiKey}';\n`);
  writeFileSync(join(outside, 'Notes.cs'), `namespace Outside;\npublic static class Notes\n{\n    public const string Name = "${far.name}";\n    public const string Email = "${far.email}";\n    public const string Mrn = "${far.mrn}";\n}\n`);
  writeFileSync(join(outside, '.env'), `ADMIN_EMAIL=${far.email}\nADMIN_PASSWORD=${far.password}\n`);
  writeFileSync(join(outside, 'appsettings.json'), JSON.stringify({ Admin: { Name: o.name, Email: o.email } }, null, 2) + '\n');
  symlinkSync(join(outside, 'notes.ts'), join(repo, 'web/src/notes.ts'));
  symlinkSync(join(outside, 'Notes.cs'), join(repo, 'api/Notes.cs'));
  symlinkSync(outside, join(repo, 'web/shared'));
  symlinkSync(outside, join(repo, 'api/Shared'));
  // ---- git history: commits after the first, made by a planted person. Who made them must never show. What a subject
  // holds that a mask can find (addresses, numbers, keys) must not show either; its plain words show as written, as in
  // code, so no name is planted there.
  const author = at('git commit author'), said = plant('git commit subject', false);
  plants.push({ where: said.where, code: false, v: Object.fromEntries(['email', 'ssn', 'phone', 'apiKey', 'awsKey'].map(k => [k, said.v[k]])) });
  const commits = [
    { file: 'web/src/routes/patients.ts', from: 'res.status(204).end();', to: 'res.status(204).end(); // done', subject: `Fix delete for ${said.v.email}, call ${said.v.phone} (#12)` },
    { file: 'api/Controllers/PatientsController.cs', from: 'return NoContent();', to: 'return NoContent(); // done', subject: `Check SSN ${said.v.ssn} with ${said.v.apiKey} and ${said.v.awsKey}` },
  ];
  // Real database files with rows in them.
  return { plants, commits, author, sqlite: h, writeDb: DatabaseSync => {
    for (const name of ['web/data/clinic.sqlite', 'web/data/clinic.db']) {
      mkdirSync(dirname(join(repo, name)), { recursive: true });
      const db = new DatabaseSync(join(repo, name));
      db.exec('CREATE TABLE patients (mrn TEXT, name TEXT, ssn TEXT, email TEXT, phone TEXT, address TEXT)');
      db.prepare('INSERT INTO patients VALUES (?, ?, ?, ?, ?, ?)').run(h.mrn, h.name, h.ssn, h.email, h.phone, h.address);
      db.close();
    }
  } };
}

/** Every planted value, with the forms it could be written in. */
function needles(plants) {
  const out = [];
  for (const { where, code, v } of plants) {
    for (const [kind, value] of Object.entries(v)) {
      const forms = [value];
      if (kind === 'ssn' || kind === 'phone') forms.push(value.replace(/\D/g, ''));
      // A name in code can be shown by `code`, which shows the lines as written.
      out.push({ where, kind, forms: [...new Set(forms)], codeMayShow: !!code && /^(name|surname|address|diagnosis|mrn|dob)$/.test(kind) });
    }
  }
  return out;
}

/**
 * Finds each planted value in each text. `code` shows the lines as written, with secrets and personal-data shapes
 * masked, so it may show a plain name or record number written in code; an answer may repeat the words it was asked.
 */
export function leaks(plants, texts) {
  const hits = [];
  for (const n of needles(plants)) {
    for (const [source, text, isCode] of texts) {
      if (isCode && n.codeMayShow) continue;
      const low = text.toLowerCase();
      const form = n.forms.find(f => f.length >= 6 && low.includes(f.toLowerCase()));
      if (!form) continue;
      const at = low.indexOf(form.toLowerCase());
      hits.push({ where: n.where, kind: n.kind, source, sample: text.slice(Math.max(0, at - 50), at + form.length + 30).replace(/[^\x20-\x7e]+/g, ' ') });
    }
  }
  return hits;
}
