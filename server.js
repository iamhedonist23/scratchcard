require("dotenv").config();

const http = require("node:http");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, "public");
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, "data");
const STATE_FILE = path.join(DATA_DIR, "event.json");
const PORT = Number.parseInt(process.env.PORT || "3000", 10);
const MAX_BODY_BYTES = 64 * 1024;
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const PIN_WINDOW_MS = 15 * 60 * 1000;
const PIN_MAX_ATTEMPTS = 5;
const SESSION_TTL_SECONDS = SESSION_TTL_MS / 1000;
const IS_VERCEL = Boolean(process.env.VERCEL);

if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  throw new Error("PORT must be an integer between 1 and 65535.");
}
if (IS_VERCEL && !process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL must be configured for Vercel deployments.");
}
if (IS_VERCEL && !process.env.APP_SECRET) {
  throw new Error("APP_SECRET must be configured for Vercel deployments.");
}
if (IS_VERCEL && (!process.env.ADMIN_PASSWORD || process.env.ADMIN_PASSWORD.length < 12)) {
  throw new Error("ADMIN_PASSWORD must be configured with at least 12 characters for Vercel deployments.");
}
if (IS_VERCEL && process.env.APP_SECRET.length < 32) {
  throw new Error("APP_SECRET must contain at least 32 characters.");
}

const sessionSecret = process.env.APP_SECRET || crypto.randomBytes(32).toString("base64url");
const pinAttempts = new Map();
let writeQueue = Promise.resolve();
let databasePool;

function getDatabase() {
  if (!process.env.DATABASE_URL) return null;
  if (!databasePool) {
    const { Pool } = require("pg");
    const databaseUrl = new URL(process.env.DATABASE_URL);
    databaseUrl.searchParams.delete("schema");
    databasePool = new Pool({
      connectionString: databaseUrl.toString(),
      max: IS_VERCEL ? 1 : 5
    });
  }
  return databasePool;
}

function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString("hex");
}

function createCode(existingCodes) {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code;
  do {
    code = Array.from({ length: 8 }, () => alphabet[crypto.randomInt(alphabet.length)]).join("");
  } while (existingCodes.has(code));
  return code;
}

function createInitialState() {
  const password = process.env.ADMIN_PASSWORD || crypto.randomBytes(12).toString("base64url");
  const salt = crypto.randomBytes(16).toString("hex");
  if (process.env.ADMIN_PASSWORD && process.env.ADMIN_PASSWORD.length < 12) {
    throw new Error("ADMIN_PASSWORD must be at least 12 characters.");
  }
  const state = {
    version: 2,
    masterAuth: { salt, passwordHash: hashPassword(password, salt) },
    teams: [],
    loginAttempts: {},
    revokedSessions: {}
  };
  return { state, password };
}

async function atomicWrite(state) {
  await fs.mkdir(DATA_DIR, { recursive: true });
  const temporary = `${STATE_FILE}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
  try {
    await fs.writeFile(temporary, JSON.stringify(state, null, 2), { encoding: "utf8", mode: 0o600 });
    for (let attempt = 0; ; attempt += 1) {
      try {
        await fs.rename(temporary, STATE_FILE);
        break;
      } catch (error) {
        if (!["EPERM", "EACCES"].includes(error.code) || attempt >= 4) throw error;
        await new Promise((resolve) => setTimeout(resolve, 10 * (attempt + 1)));
      }
    }
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

async function readState() {
  const database = getDatabase();
  if (database) {
    await database.query(`CREATE TABLE IF NOT EXISTS santa_state (
      id integer PRIMARY KEY CHECK (id = 1),
      revision bigint NOT NULL,
      state jsonb NOT NULL
    )`);
    let rows = (await database.query("SELECT state FROM santa_state WHERE id = 1")).rows;
    if (rows.length === 0) {
      let initialized;
      if (!IS_VERCEL) {
        try {
          const legacyState = JSON.parse(await fs.readFile(STATE_FILE, "utf8"));
          initialized = { state: migrateState(legacyState), password: null };
        } catch (error) {
          if (error.code !== "ENOENT") throw error;
        }
      }
      if (!initialized) initialized = createInitialState();
      const inserted = await database.query(
        "INSERT INTO santa_state (id, revision, state) VALUES (1, 0, $1::jsonb) ON CONFLICT (id) DO NOTHING",
        [JSON.stringify(initialized.state)]
      );
      if (inserted.rowCount) {
        console.log("Initialized the persistent Secret Santa event store.");
        if (initialized.password && !process.env.ADMIN_PASSWORD) {
          console.log(`First-run master admin password: ${initialized.password}`);
          console.log("Save this password now. It will not be displayed again.");
        }
      }
      rows = (await database.query("SELECT state FROM santa_state WHERE id = 1")).rows;
      if (rows.length === 0) throw new Error("Could not initialize the persistent event store.");
    }
    return migrateState(rows[0].state);
  }
  try {
    return migrateState(JSON.parse(await fs.readFile(STATE_FILE, "utf8")));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    const initialized = createInitialState();
    await atomicWrite(initialized.state);
    console.log(`\nFirst-run admin password: ${initialized.password}`);
    console.log("Save this password now. It will not be displayed again.\n");
    return initialized.state;
  }
}

function makeTeam(name, password, participants = []) {
  const salt = crypto.randomBytes(16).toString("hex");
  return {
    id: crypto.randomUUID(),
    name,
    adminAuth: { salt, passwordHash: hashPassword(password, salt) },
    authVersion: 1,
    sessionVersion: 1,
    participants,
    assignments: null,
    drawnAt: null,
    activationAt: null,
    draftAssignments: null,
    draftAt: null
  };
}

function migrateState(state) {
  if (state.version >= 2 && Array.isArray(state.teams)) {
    state.loginAttempts = state.loginAttempts || {};
    state.revokedSessions = state.revokedSessions || {};
    for (const team of state.teams) {
      if (team.activationAt === undefined) team.activationAt = null;
    }
    return state;
  }
  const legacyPasswordAuth = state.adminAuth;
  if (!legacyPasswordAuth) throw new Error("Stored event data has an unsupported format.");
  return {
    version: 2,
    masterAuth: legacyPasswordAuth,
    loginAttempts: {},
    revokedSessions: {},
    teams: [{
      id: "00000000-0000-4000-8000-000000000001",
      name: "My Team",
      adminAuth: legacyPasswordAuth,
      authVersion: 1,
      sessionVersion: 1,
      participants: state.participants || [],
      assignments: state.assignments || null,
      drawnAt: state.drawnAt || null,
      activationAt: null,
      draftAssignments: state.draftAssignments || null,
      draftAt: state.draftAt || null
    }]
  };
}

async function transact(operation) {
  const database = getDatabase();
  if (database) {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const rows = (await database.query("SELECT revision, state FROM santa_state WHERE id = 1")).rows;
      if (rows.length === 0) {
        await readState();
        continue;
      }
      const revision = Number(rows[0].revision);
      const state = migrateState(rows[0].state);
      const result = await operation(state);
      const updated = await database.query(
        "UPDATE santa_state SET state = $1::jsonb, revision = revision + 1 WHERE id = 1 AND revision = $2 RETURNING revision",
        [JSON.stringify(state), revision]
      );
      if (updated.rowCount) return result;
    }
    throw new Error("The event changed too frequently to save. Please retry your action.");
  }
  const pending = writeQueue.then(async () => {
    const state = await readState();
    const result = await operation(state);
    await atomicWrite(state);
    return result;
  });
  writeQueue = pending.then(() => undefined, () => undefined);
  return pending;
}

function transactTeam(teamId, operation) {
  return transact((state) => {
    const team = state.teams.find((entry) => entry.id === teamId);
    if (!team) return { status: 404, error: "Team not found." };
    return operation(team);
  });
}

function getTeam(state, teamId) {
  return state.teams.find((team) => team.id === teamId) || null;
}

function sendJson(response, status, value) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  response.end(JSON.stringify(value));
}

function setCookie(response, name, value, maxAge) {
  response.setHeader("Set-Cookie", `${name}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${IS_VERCEL ? "; Secure" : ""}`);
}

function getCookies(request) {
  const result = {};
  for (const part of (request.headers.cookie || "").split(";")) {
    const separator = part.indexOf("=");
    if (separator > 0) result[part.slice(0, separator).trim()] = part.slice(separator + 1).trim();
  }
  return result;
}

function getSession(request, role) {
  const cookies = getCookies(request);
  const token = role === "admin" ? cookies.santa_admin : cookies.santa_participant;
  if (!token) return null;
  const [encoded, signature] = token.split(".");
  if (!encoded || !signature) return null;
  const expected = crypto.createHmac("sha256", sessionSecret).update(encoded).digest("base64url");
  if (!timingSafeTextEqual(signature, expected)) return null;
  let session;
  try {
    session = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (session.role !== role || session.expiresAt < Date.now()) return null;
  session.tokenId = crypto.createHash("sha256").update(token).digest("hex");
  return session;
}

async function isSessionRevoked(session) {
  const state = await readState();
  return (state.revokedSessions[session.tokenId] || 0) > Date.now();
}

function createSession(response, role, values = {}) {
  const encoded = Buffer.from(JSON.stringify({
    role,
    ...values,
    expiresAt: Date.now() + SESSION_TTL_MS
  })).toString("base64url");
  const signature = crypto.createHmac("sha256", sessionSecret).update(encoded).digest("base64url");
  setCookie(response, role === "admin" ? "santa_admin" : "santa_participant",
    `${encoded}.${signature}`, SESSION_TTL_SECONDS);
}

function timingSafeTextEqual(left, right) {
  const leftBuffer = Buffer.from(String(left));
  const rightBuffer = Buffer.from(String(right));
  return leftBuffer.length === rightBuffer.length && crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

async function readBody(request) {
  if (request.body !== undefined) {
    if (typeof request.body === "object" && request.body !== null) return request.body;
    if (typeof request.body === "string") {
      try {
        return request.body ? JSON.parse(request.body) : {};
      } catch {
        const error = new Error("Request must contain valid JSON.");
        error.status = 400;
        throw error;
      }
    }
  }
  let body = "";
  for await (const chunk of request) {
    body += chunk;
    if (Buffer.byteLength(body) > MAX_BODY_BYTES) {
      const error = new Error("Request body is too large.");
      error.status = 413;
      throw error;
    }
  }
  try {
    return body ? JSON.parse(body) : {};
  } catch {
    const error = new Error("Request must contain valid JSON.");
    error.status = 400;
    throw error;
  }
}

function normalizeName(name) {
  return String(name).trim().replace(/\s+/g, " ").normalize("NFKC").toLocaleLowerCase();
}

function validateName(name) {
  if (typeof name !== "string") return "Enter a participant name.";
  const cleaned = name.trim().replace(/\s+/g, " ");
  if (cleaned.length < 1 || cleaned.length > 60) return "Names must be between 1 and 60 characters.";
  if (/[\u0000-\u001f\u007f]/.test(cleaned)) return "Names cannot contain control characters.";
  return null;
}

function hasDraw(state) {
  return Boolean(state.assignments && state.drawnAt);
}

function hasDraft(state) {
  return Boolean(state.draftAssignments && state.draftAt);
}

function drawStatus(state, now = Date.now()) {
  if (!hasDraw(state)) return "Draft";
  if (state.activationAt && Date.parse(state.activationAt) > now) return "Scheduled";
  return "Active";
}

function parseActivationTime(value) {
  if (value === undefined || value === null) return { activationAt: null };
  if (typeof value !== "string" || !/(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) {
    return { error: "Choose a valid date and time to schedule activation." };
  }
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return { error: "Choose a valid date and time to schedule activation." };
  if (timestamp <= Date.now()) return { error: "Scheduled activation must be in the future. Choose Activate now instead." };
  return { activationAt: new Date(timestamp).toISOString() };
}

function invalidateDraw(state) {
  state.sessionVersion += 1;
  state.assignments = null;
  state.drawnAt = null;
  state.activationAt = null;
  state.draftAssignments = null;
  state.draftAt = null;
  for (const participant of state.participants) {
    participant.openedAt = null;
    participant.scratchedAt = null;
    participant.revealedAt = null;
  }
}

function buildAdminState(state) {
  return {
    team: { id: state.id, name: state.name },
    participants: state.participants.map(({ id, name, accessCode, openedAt, scratchedAt, revealedAt }) => ({
      id, name, accessCode, opened: Boolean(openedAt), scratched: Boolean(scratchedAt), revealed: Boolean(revealedAt)
    })),
    total: state.participants.length,
    drawGenerated: hasDraw(state),
    drawnAt: state.drawnAt,
    activationAt: state.activationAt,
    status: drawStatus(state),
    draftReady: hasDraft(state),
    draftAt: state.draftAt || null,
    openedCount: state.participants.filter((participant) => participant.openedAt).length,
    scratchedCount: state.participants.filter((participant) => participant.scratchedAt).length,
    revealedCount: state.participants.filter((participant) => participant.revealedAt).length
  };
}

function shuffle(items) {
  const result = items.slice();
  for (let index = result.length - 1; index > 0; index -= 1) {
    const swapIndex = crypto.randomInt(index + 1);
    [result[index], result[swapIndex]] = [result[swapIndex], result[index]];
  }
  return result;
}

function createDerangement(participants) {
  const participantIds = participants.map((participant) => participant.id);
  for (let attempt = 0; attempt < 10000; attempt += 1) {
    const recipients = shuffle(participantIds);
    if (new Set(recipients).size === participantIds.length &&
        recipients.every((recipientId, index) => recipientId !== participantIds[index])) {
      return Object.fromEntries(participantIds.map((id, index) => [id, recipients[index]]));
    }
  }
  throw new Error("Unable to generate a valid draw. Please try again.");
}

function getRateLimit(ip) {
  const now = Date.now();
  const record = pinAttempts.get(ip);
  if (!record || record.resetAt <= now) {
    const fresh = { count: 0, resetAt: now + PIN_WINDOW_MS };
    pinAttempts.set(ip, fresh);
    return fresh;
  }
  return record;
}

async function loginRateLimit(ip) {
  if (!getDatabase()) return getRateLimit(ip);
  const state = await readState();
  const record = state.loginAttempts[ip];
  if (!record || record.resetAt <= Date.now()) return { count: 0, resetAt: Date.now() + PIN_WINDOW_MS };
  return record;
}

async function recordFailedLogin(ip) {
  if (!getDatabase()) {
    getRateLimit(ip).count += 1;
    return;
  }
  await transact((state) => {
    const now = Date.now();
    const record = state.loginAttempts[ip];
    if (!record || record.resetAt <= now) {
      state.loginAttempts[ip] = { count: 1, resetAt: now + PIN_WINDOW_MS };
      return;
    }
    record.count += 1;
  });
}

async function clearLoginAttempts(ip) {
  if (!getDatabase()) {
    pinAttempts.delete(ip);
    return;
  }
  await transact((state) => {
    delete state.loginAttempts[ip];
  });
}

async function checkLoginRateLimit(request, response) {
  const forwardedFor = request.headers["x-forwarded-for"];
  const ip = (typeof forwardedFor === "string" ? forwardedFor.split(",")[0].trim() : "") ||
    request.socket?.remoteAddress || "unknown";
  const key = crypto.createHmac("sha256", sessionSecret).update(ip).digest("hex");
  const record = await loginRateLimit(key);
  if (record.count >= PIN_MAX_ATTEMPTS) {
    response.setHeader("Retry-After", String(Math.ceil((record.resetAt - Date.now()) / 1000)));
    sendJson(response, 429, { error: "Too many attempts. Please wait 15 minutes before trying again." });
    return null;
  }
  return key;
}

async function serveStatic(request, response, pathname) {
  const routes = new Set(["/", "/scratch", "/admin", "/admin/login", "/admin/teams", "/admin/participants", "/admin/draw"]);
  const requested = routes.has(pathname) ? "index.html" : pathname.slice(1);
  const resolved = path.resolve(PUBLIC_DIR, requested);
  if (!resolved.startsWith(`${PUBLIC_DIR}${path.sep}`)) {
    sendJson(response, 404, { error: "Not found." });
    return;
  }
  let content;
  try {
    content = await fs.readFile(resolved);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "EISDIR") {
      sendJson(response, 404, { error: "Not found." });
      return;
    }
    throw error;
  }
  const extension = path.extname(resolved);
  const contentType = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".svg": "image/svg+xml"
  }[extension] || "application/octet-stream";
  response.writeHead(200, {
    "Content-Type": contentType,
    "Cache-Control": "no-cache",
    "X-Content-Type-Options": "nosniff"
  });
  response.end(content);
}

async function handleApi(request, response, url) {
  const route = `${request.method} ${url.pathname}`;

  if (route === "POST /api/admin/login") {
    const ip = await checkLoginRateLimit(request, response);
    if (!ip) return;
    const body = await readBody(request);
    const state = await readState();
    if (typeof body.password !== "string" ||
        !timingSafeTextEqual(hashPassword(body.password, state.masterAuth.salt), state.masterAuth.passwordHash)) {
      await recordFailedLogin(ip);
      sendJson(response, 401, { error: "That master admin password is not correct." });
      return;
    }
    await clearLoginAttempts(ip);
    createSession(response, "admin", { isMaster: true, teamId: null });
    sendJson(response, 200, { ok: true, isMaster: true });
    return;
  }

  if (route === "POST /api/admin/team-login") {
    const ip = await checkLoginRateLimit(request, response);
    if (!ip) return;
    const body = await readBody(request);
    const state = await readState();
    const team = getTeam(state, body.teamId);
    if (!team || typeof body.password !== "string" ||
        !timingSafeTextEqual(hashPassword(body.password, team.adminAuth.salt), team.adminAuth.passwordHash)) {
      await recordFailedLogin(ip);
      sendJson(response, 401, { error: "Team name or admin password is not correct." });
      return;
    }
    await clearLoginAttempts(ip);
    createSession(response, "admin", {
      isMaster: false,
      teamId: team.id,
      authVersion: team.authVersion
    });
    sendJson(response, 200, { ok: true });
    return;
  }

  if (route === "GET /api/teams") {
    const state = await readState();
    sendJson(response, 200, { teams: state.teams.map(({ id, name }) => ({ id, name })) });
    return;
  }

  if (route === "POST /api/participant/login") {
    const ip = await checkLoginRateLimit(request, response);
    if (!ip) return;
    const body = await readBody(request);
    const state = await readState();
    const team = getTeam(state, body.teamId);
    const participant = team?.participants.find((entry) => normalizeName(entry.name) === normalizeName(body.name));
    const valid = participant && typeof body.code === "string" &&
      timingSafeTextEqual(participant.accessCode, body.code.trim().toUpperCase());
    if (!valid) {
      await recordFailedLogin(ip);
      sendJson(response, 401, { error: "Name or access code is not correct." });
      return;
    }
    await clearLoginAttempts(ip);
    createSession(response, "participant", {
      participantId: participant.id,
      teamId: team.id,
      sessionVersion: team.sessionVersion
    });
    sendJson(response, 200, { ok: true });
    return;
  }

  if (route === "POST /api/logout") {
    const sessionsToRevoke = [
      getSession(request, "admin"),
      getSession(request, "participant")
    ].filter(Boolean);
    if (sessionsToRevoke.length) {
      await transact((state) => {
        const now = Date.now();
        for (const [tokenId, expiresAt] of Object.entries(state.revokedSessions)) {
          if (expiresAt <= now) delete state.revokedSessions[tokenId];
        }
        for (const session of sessionsToRevoke) {
          state.revokedSessions[session.tokenId] = session.expiresAt;
        }
      });
    }
    response.setHeader("Set-Cookie", [
      `santa_admin=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${IS_VERCEL ? "; Secure" : ""}`,
      `santa_participant=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${IS_VERCEL ? "; Secure" : ""}`
    ]);
    sendJson(response, 200, { ok: true });
    return;
  }

  if (route === "GET /api/admin/session") {
    const session = getSession(request, "admin");
    const authenticated = session && !(await isSessionRevoked(session));
    sendJson(response, 200, {
      authenticated: Boolean(authenticated),
      isMaster: Boolean(authenticated && session.isMaster),
      teamId: authenticated ? session.teamId || null : null
    });
    return;
  }

  if (url.pathname.startsWith("/api/admin/")) {
    const adminSession = getSession(request, "admin");
    if (!adminSession || await isSessionRevoked(adminSession)) {
      sendJson(response, 401, { error: "Admin sign-in is required." });
      return;
    }
    if (route === "GET /api/admin/teams") {
      if (!adminSession.isMaster) {
        sendJson(response, 403, { error: "Only the master admin can manage teams." });
        return;
      }
      const state = await readState();
      sendJson(response, 200, {
        teams: state.teams.map((team) => ({
          id: team.id, name: team.name, total: team.participants.length,
          drawGenerated: hasDraw(team),
          activationAt: team.activationAt,
          createdAt: team.drawnAt,
          status: drawStatus(team)
        }))
      });
      return;
    }
    if (route === "POST /api/admin/select-team") {
      if (!adminSession.isMaster) {
        sendJson(response, 403, { error: "Only the master admin can switch teams." });
        return;
      }
      const body = await readBody(request);
      const state = await readState();
      const team = getTeam(state, body.teamId);
      if (!team) {
        sendJson(response, 404, { error: "Team not found." });
        return;
      }
      createSession(response, "admin", { isMaster: true, teamId: team.id });
      sendJson(response, 200, { ok: true });
      return;
    }
    if (route === "POST /api/admin/teams") {
      if (!adminSession.isMaster) {
        sendJson(response, 403, { error: "Only the master admin can create teams." });
        return;
      }
      const body = await readBody(request);
      if (typeof body.name !== "string" || body.name.trim().length < 1 || body.name.trim().length > 60) {
        sendJson(response, 400, { error: "Team names must be between 1 and 60 characters." });
        return;
      }
      if (typeof body.password !== "string" || body.password.length < 12) {
        sendJson(response, 400, { error: "Team admin passwords must be at least 12 characters." });
        return;
      }
      const outcome = await transact((state) => {
        const name = body.name.trim().replace(/\s+/g, " ");
        if (state.teams.some((team) => normalizeName(team.name) === normalizeName(name))) {
          return { status: 409, error: "A team with that name already exists." };
        }
        state.teams.push(makeTeam(name, body.password));
        return { status: 201 };
      });
      if (outcome.status !== 201) {
        sendJson(response, outcome.status, { error: outcome.error });
        return;
      }
      sendJson(response, 201, { ok: true });
      return;
    }
    const teamManagementRoute = url.pathname.match(/^\/api\/admin\/teams\/([0-9a-f-]+)$/i);
    if (teamManagementRoute && (request.method === "PATCH" || request.method === "DELETE")) {
      if (!adminSession.isMaster) {
        sendJson(response, 403, { error: "Only the master admin can manage teams." });
        return;
      }
      const body = request.method === "PATCH" ? await readBody(request) : {};
      if (request.method === "PATCH" &&
          (typeof body.name !== "string" || body.name.trim().length < 1 || body.name.trim().length > 60)) {
        sendJson(response, 400, { error: "Team names must be between 1 and 60 characters." });
        return;
      }
      if (request.method === "PATCH" && body.password !== undefined &&
          (typeof body.password !== "string" || body.password.length < 12)) {
        sendJson(response, 400, { error: "Team admin passwords must be at least 12 characters." });
        return;
      }
      const outcome = await transact((state) => {
        const teamIndex = state.teams.findIndex((entry) => entry.id === teamManagementRoute[1]);
        if (teamIndex < 0) return { status: 404, error: "Team not found." };
        if (request.method === "DELETE") {
          state.teams.splice(teamIndex, 1);
          return { status: 200 };
        }
        const team = state.teams[teamIndex];
        const name = body.name.trim().replace(/\s+/g, " ");
        if (state.teams.some((entry) => entry.id !== team.id && normalizeName(entry.name) === normalizeName(name))) {
          return { status: 409, error: "A team with that name already exists." };
        }
        team.name = name;
        if (body.password !== undefined) {
          const salt = crypto.randomBytes(16).toString("hex");
          team.adminAuth = { salt, passwordHash: hashPassword(body.password, salt) };
          team.authVersion += 1;
        }
        return { status: 200 };
      });
      if (outcome.status !== 200) {
        sendJson(response, outcome.status, { error: outcome.error });
        return;
      }
      sendJson(response, 200, { ok: true });
      return;
    }
    if (!adminSession.teamId) {
      sendJson(response, 409, { error: "Select a team to continue." });
      return;
    }
    const currentState = await readState();
    const currentTeam = getTeam(currentState, adminSession.teamId);
    if (!currentTeam || (!adminSession.isMaster && currentTeam.authVersion !== adminSession.authVersion)) {
      sendJson(response, 401, { error: "This team admin session has expired. Sign in again." });
      return;
    }
    if (route === "GET /api/admin/state") {
      sendJson(response, 200, buildAdminState(currentTeam));
      return;
    }
    if (route === "POST /api/admin/participants") {
      const body = await readBody(request);
      const names = Array.isArray(body.names) ? body.names : [body.name];
      if (!names.length || names.length > 500) {
        sendJson(response, 400, { error: "Add between 1 and 500 names at a time." });
        return;
      }
      const outcome = await transactTeam(adminSession.teamId, (state) => {
        const existing = new Set(state.participants.map((participant) => normalizeName(participant.name)));
        const normalizedBatch = new Set();
        const cleaned = [];
        for (const name of names) {
          const error = validateName(name);
          if (error) return { status: 400, error };
          const normalized = normalizeName(name);
          if (existing.has(normalized) || normalizedBatch.has(normalized)) {
            return { status: 409, error: `"${String(name).trim()}" duplicates an existing name.` };
          }
          normalizedBatch.add(normalized);
          cleaned.push(String(name).trim().replace(/\s+/g, " "));
        }
        const codes = new Set(state.participants.map((participant) => participant.accessCode));
        for (const name of cleaned) {
          state.participants.push({
            id: crypto.randomUUID(),
            name,
            accessCode: createCode(codes),
            openedAt: null,
            scratchedAt: null,
            revealedAt: null
          });
        }
        invalidateDraw(state);
        return { status: 201, added: cleaned.length };
      });
      if (outcome.status !== 201) {
        sendJson(response, outcome.status, { error: outcome.error });
        return;
      }
      sendJson(response, 201, { ok: true, added: outcome.added });
      return;
    }
    const participantRoute = url.pathname.match(/^\/api\/admin\/participants\/([0-9a-f-]+)$/i);
    if (participantRoute && request.method === "PATCH") {
      const body = await readBody(request);
      const validationError = validateName(body.name);
      if (validationError) {
        sendJson(response, 400, { error: validationError });
        return;
      }
      const name = body.name.trim().replace(/\s+/g, " ");
      const outcome = await transactTeam(adminSession.teamId, (state) => {
        const participant = state.participants.find((entry) => entry.id === participantRoute[1]);
        if (!participant) return { status: 404, error: "Participant not found." };
        if (state.participants.some((entry) => entry.id !== participant.id && normalizeName(entry.name) === normalizeName(name))) {
          return { status: 409, error: "A participant with that name already exists." };
        }
        participant.name = name;
        invalidateDraw(state);
        return { status: 200 };
      });
      if (outcome.status !== 200) {
        sendJson(response, outcome.status, { error: outcome.error });
        return;
      }
      sendJson(response, 200, { ok: true });
      return;
    }
    if (participantRoute && request.method === "DELETE") {
      const outcome = await transactTeam(adminSession.teamId, (state) => {
        const index = state.participants.findIndex((entry) => entry.id === participantRoute[1]);
        if (index < 0) return { status: 404, error: "Participant not found." };
        state.participants.splice(index, 1);
        invalidateDraw(state);
        return { status: 200 };
      });
      if (outcome.status !== 200) {
        sendJson(response, outcome.status, { error: outcome.error });
        return;
      }
      sendJson(response, 200, { ok: true });
      return;
    }
    if (route === "POST /api/admin/shuffle") {
      const outcome = await transactTeam(adminSession.teamId, (state) => {
        if (state.participants.length < 2) return { status: 400, error: "Add at least two participants before drawing." };
        state.draftAssignments = createDerangement(state.participants);
        state.draftAt = new Date().toISOString();
        return { status: 201 };
      });
      if (outcome.status !== 201) {
        sendJson(response, outcome.status, { error: outcome.error });
        return;
      }
      sendJson(response, 201, { ok: true });
      return;
    }
    if (route === "POST /api/admin/finalize-draw") {
      const body = await readBody(request);
      if (!body || body.confirmation !== "PUBLISH DRAW") {
        sendJson(response, 400, { error: 'Confirm by sending "PUBLISH DRAW".' });
        return;
      }
      const activation = parseActivationTime(body.activationAt);
      if (activation.error) {
        sendJson(response, 400, { error: activation.error });
        return;
      }
      const outcome = await transactTeam(adminSession.teamId, (state) => {
        if (!hasDraft(state)) return { status: 409, error: "Shuffle a draft before publishing the draw." };
        state.assignments = state.draftAssignments;
        state.drawnAt = new Date().toISOString();
        state.activationAt = activation.activationAt;
        state.draftAssignments = null;
        state.draftAt = null;
        for (const participant of state.participants) {
          participant.openedAt = null;
          participant.scratchedAt = null;
          participant.revealedAt = null;
        }
        return { status: 201 };
      });
      if (outcome.status !== 201) {
        sendJson(response, outcome.status, { error: outcome.error });
        return;
      }
      sendJson(response, 201, { ok: true });
      return;
    }
    if (route === "POST /api/admin/activation") {
      const body = await readBody(request);
      const activation = parseActivationTime(body.activationAt);
      if (activation.error) {
        sendJson(response, 400, { error: activation.error });
        return;
      }
      const outcome = await transactTeam(adminSession.teamId, (state) => {
        if (drawStatus(state) !== "Scheduled") {
          return { status: 409, error: "Only a scheduled draw can be edited before activation." };
        }
        state.activationAt = activation.activationAt;
        return { status: 200 };
      });
      if (outcome.status !== 200) {
        sendJson(response, outcome.status, { error: outcome.error });
        return;
      }
      sendJson(response, 200, { ok: true });
      return;
    }
    if (route === "POST /api/admin/reset") {
      const body = await readBody(request);
      if (body.confirmation !== "RESET EVENT") {
        sendJson(response, 400, { error: 'Type "RESET EVENT" to confirm.' });
        return;
      }
      await transactTeam(adminSession.teamId, (state) => {
        state.participants = [];
        state.assignments = null;
        state.drawnAt = null;
        state.activationAt = null;
        state.draftAssignments = null;
        state.draftAt = null;
      });
      sendJson(response, 200, { ok: true });
      return;
    }
    sendJson(response, 404, { error: "Admin endpoint not found." });
    return;
  }

  if (url.pathname.startsWith("/api/participant/")) {
    const session = getSession(request, "participant");
    if (!session || await isSessionRevoked(session)) {
      sendJson(response, 401, { error: "Enter your name and access code to continue." });
      return;
    }
    const state = await readState();
    const team = getTeam(state, session.teamId);
    if (!team || team.sessionVersion !== session.sessionVersion) {
      sendJson(response, 401, { error: "Your participant session has expired. Sign in again." });
      return;
    }
    if (route === "GET /api/participant/card") {
      const result = await transactTeam(session.teamId, (state) => {
        if (state.sessionVersion !== session.sessionVersion) return { status: 401 };
        const participant = state.participants.find((entry) => entry.id === session.participantId);
        if (!participant || !hasDraw(state)) return { status: 409 };
        if (drawStatus(state) === "Scheduled") {
          return {
            status: 200,
            card: {
              name: participant.name,
              status: "scheduled",
              activationAt: state.activationAt,
              serverTime: new Date().toISOString()
            }
          };
        }
        participant.openedAt = participant.openedAt || new Date().toISOString();
        const recipientId = participant.revealedAt && state.assignments[participant.id];
        const recipient = recipientId && state.participants.find((entry) => entry.id === recipientId);
        return {
          status: 200,
          card: {
            name: participant.name,
            status: "active",
            revealed: Boolean(participant.revealedAt),
            recipientName: recipient ? recipient.name : null
          }
        };
      });
      if (result.status !== 200) {
        if (result.status === 401) {
          sendJson(response, 401, { error: "Your participant session has expired. Sign in again." });
          return;
        }
        sendJson(response, result.status, { error: "Your card is not available yet. Ask the event admin for help." });
        return;
      }
      sendJson(response, 200, result.card);
      return;
    }
    if (route === "POST /api/participant/scratch") {
      const result = await transactTeam(session.teamId, (state) => {
        if (state.sessionVersion !== session.sessionVersion) return false;
        const participant = state.participants.find((entry) => entry.id === session.participantId);
        if (!participant || !hasDraw(state) || drawStatus(state) !== "Active") return false;
        participant.scratchedAt = participant.scratchedAt || new Date().toISOString();
        return true;
      });
      if (result !== true) {
        sendJson(response, 409, { error: "Your card is not available yet." });
        return;
      }
      sendJson(response, 200, { ok: true });
      return;
    }
    if (route === "POST /api/participant/reveal") {
      const result = await transactTeam(session.teamId, (state) => {
        if (state.sessionVersion !== session.sessionVersion) return null;
        const participant = state.participants.find((entry) => entry.id === session.participantId);
        if (!participant || !hasDraw(state) || drawStatus(state) !== "Active" || !participant.scratchedAt) return null;
        participant.revealedAt = participant.revealedAt || new Date().toISOString();
        const recipient = state.participants.find((entry) => entry.id === state.assignments[participant.id]);
        if (!recipient) throw new Error("Stored draw contains an invalid recipient.");
        return recipient.name;
      });
      if (typeof result !== "string") {
        sendJson(response, 409, { error: "Scratch your card before revealing the surprise." });
        return;
      }
      sendJson(response, 200, { recipientName: result });
      return;
    }
    sendJson(response, 404, { error: "Participant endpoint not found." });
    return;
  }

  sendJson(response, 404, { error: "Not found." });
}

async function main() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  await readState();
  const server = http.createServer(requestHandler);

  server.listen(PORT, "0.0.0.0", () => {
    console.log(`Secret Santa is ready on port ${PORT}.`);
    console.log(`Participant URL: http://localhost:${PORT}`);
    const addresses = [];
    for (const interfaces of Object.values(os.networkInterfaces())) {
      for (const entry of interfaces || []) {
        if (entry.family === "IPv4" && !entry.internal) addresses.push(entry.address);
      }
    }
    if (addresses.length) {
      for (const address of [...new Set(addresses)]) {
        console.log(`LAN participant URL: http://${address}:${PORT}`);
        console.log(`LAN admin URL:       http://${address}:${PORT}/admin`);
      }
    } else {
      console.log("No active LAN IPv4 address was found.");
    }
    console.log("Keep this terminal open while the event is running.");
  });
}

async function requestHandler(request, response) {
  response.setHeader("X-Frame-Options", "DENY");
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'self'; frame-ancestors 'none'");
  try {
    const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
    if (url.pathname.startsWith("/api/")) {
      await handleApi(request, response, url);
    } else if (request.method === "GET") {
      await serveStatic(request, response, decodeURIComponent(url.pathname));
    } else {
      sendJson(response, 405, { error: "Method not allowed." });
    }
  } catch (error) {
    console.error("Request failed:", error);
    if (!response.headersSent) sendJson(response, error.status || 500, { error: error.status ? error.message : "The server could not complete that request." });
    else response.destroy();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error("Could not start Secret Santa:", error);
    process.exitCode = 1;
  });
}

module.exports = { requestHandler };
