// Cloudflare Workers limits native PBKDF2 to 100,000 iterations.
// Additional protection: a separate 256-bit server-side pepper (never in D1 or Git).
const ITERATIONS = 100000;
const MAX_BODY_BYTES = 4096;
const encoder = new TextEncoder();
const pepperConfigured = env =>
  typeof env.PASSWORD_PEPPER === "string" && /^[0-9a-f]{64}$/i.test(env.PASSWORD_PEPPER);

function json(data, status = 200, extra = {}) {
  return Response.json(data, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      ...extra
    }
  });
}

function hex(bytes) {
  return Array.from(bytes, b =>
    b.toString(16).padStart(2, "0")
  ).join("");
}

async function sha256(value) {
  const data = encoder.encode(value);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return new Uint8Array(digest);
}

async function verifySecret(received, expected) {
  if (!received || !expected) return false;

  const a = await sha256(received);
  const b = await sha256(expected);

  let difference = 0;

  for (let i = 0; i < a.length; i++) {
    difference |= a[i] ^ b[i];
  }

  return difference === 0;
}

async function passwordMac(password, pepper, salt) {
  const key = await crypto.subtle.importKey(
    "raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]
  );
  const derived = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: ITERATIONS, hash: "SHA-256" },
    key, 256
  );
  // Post-hash HMAC: the random pepper is stored as a separate Workers secret.
  const pepperBytes = Uint8Array.from(pepper.match(/../g), byte => parseInt(byte, 16));
  const pepperKey = await crypto.subtle.importKey(
    "raw", pepperBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const mac = await crypto.subtle.sign("HMAC", pepperKey, derived);
  return new Uint8Array(mac);
}

async function hashPassword(password, pepper) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return ["pbkdf2_sha256_hmac_v1", ITERATIONS, hex(salt), hex(await passwordMac(password, pepper, salt))].join("$");
}

async function verifyPassword(password, pepper, stored) {
  const match = /^pbkdf2_sha256_hmac_v1\$100000\$([0-9a-f]{32})\$([0-9a-f]{64})$/.exec(stored || "");
  const salt = match ? Uint8Array.from(match[1].match(/../g), b => parseInt(b, 16)) : new Uint8Array(16);
  const mac = await passwordMac(password, pepper, salt);
  const expected = match ? match[2] : "0".repeat(64);
  let diff = 0;
  const actual = hex(mac);
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ actual.charCodeAt(i);
  return !!match && diff === 0;
}

async function readJson(request) {
  const reader = request.body?.getReader();
  if (!reader) throw new Error("invalid_json");
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) {
        await reader.cancel();
        throw new Error("body_too_large");
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  const data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("invalid_json");
  }
  return data;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (request.method === "POST" && path.startsWith("/api/auth/") &&
        request.headers.get("Origin") !== url.origin) {
      return json({ erreur: "Origine refusée" }, 403);
    }
    if (path === "/api/auth/login" || path === "/api/auth/session" ||
        path === "/api/auth/logout" || path === "/api/auth/collaborateurs") {
      try { return await authRoute(request, env, path); }
      catch (error) {
        console.error("VENTE 360 : service authentification indisponible", error?.name || "Error");
        return json({ erreur: "Service temporairement indisponible." }, 503);
      }
    }
    if (!path.startsWith("/api/")) {
      try { return await servePage(request, env, path); }
      catch (error) {
        console.error("VENTE 360 : accès indisponible", error?.name || "Error");
        return new Response("Service temporairement indisponible.", { status: 503, headers: PAGE_HEADERS });
      }
    }

    if (url.pathname === "/api/status") {
      if (request.method !== "GET") return json({ erreur: "Méthode non autorisée" }, 405);
      try {
        await env.DB.prepare("SELECT 1").first();

        return json({
          application: "VENTE 360",
          database: "connectée"
        });
      } catch {
        return json({ database: "erreur de connexion" }, 503);
      }
    }

    if (url.pathname === "/api/auth/setup-status") {
      if (request.method !== "GET") {
        return json({ erreur: "Méthode non autorisée" }, 405);
      }

      try {
        const result = await env.DB.prepare(
          "SELECT COUNT(*) AS total FROM collaborateurs WHERE role = 'administrateur'"
        ).first();

        return json({
          application: "VENTE 360",
          administrateur_existant: Number(result.total) > 0,
          authentification: "V0.7",
          initialisation_configuree: Boolean(env.ADMIN_SETUP_SECRET && pepperConfigured(env))
        });
      } catch {
        return json({ erreur: "Vérification impossible" }, 503);
      }
    }

    if (url.pathname === "/api/auth/setup-admin") {
      if (request.method !== "POST") {
        return json({ erreur: "Méthode non autorisée" }, 405);
      }

      if (!env.DB || !env.ADMIN_SETUP_SECRET || !pepperConfigured(env)) {
        console.warn("Initialisation administrateur : configuration incomplète");
        return json({ erreur: "Configuration de l'initialisation incomplète", code: "SETUP_CONFIG" }, 503);
      }

      if (
        request.headers.get("content-type")
          ?.split(";")[0].trim().toLowerCase() !== "application/json"
      ) {
        return json({ erreur: "Format JSON requis" }, 415);
      }

      const length = Number(
        request.headers.get("content-length") || 0
      );

      if (length > MAX_BODY_BYTES) {
        return json({ erreur: "Requête trop volumineuse" }, 413);
      }

      let data;
      try {
        data = await readJson(request);
      } catch (error) {
        if (error?.message === "body_too_large") {
          return json({ erreur: "Requête trop volumineuse" }, 413);
        }
        return json({ erreur: "Données invalides" }, 400);
      }
      if (!["nom", "prenom", "email", "password", "secret"].every(
        field => typeof data[field] === "string"
      )) {
        return json({ erreur: "Informations invalides" }, 400);
      }

      const nom = data.nom.trim();
      const prenom = data.prenom.trim();
      const email = data.email.trim().toLowerCase();
      const password = data.password;
      const secret = data.secret;

      if (
        !nom || nom.length > 100 ||
        !prenom || prenom.length > 100 ||
        email.length > 254 ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
        password.length < 12 ||
        password.length > 128
      ) {
        return json({ erreur: "Informations invalides" }, 400);
      }

      const authorized = await verifySecret(
        secret,
        env.ADMIN_SETUP_SECRET
      );

      if (!authorized) {
        return json({ erreur: "Activation refusée" }, 403);
      }

      try {
        const existing = await env.DB.prepare(
          "SELECT id FROM collaborateurs WHERE role = 'administrateur' LIMIT 1"
        ).first();

        if (existing) {
          return json({ erreur: "Initialisation déjà effectuée" }, 409);
        }

        let passwordHash;
        try {
          passwordHash = await hashPassword(password, env.PASSWORD_PEPPER);
        } catch (error) {
          // Do not log request data, credentials, salts or resulting hashes.
          console.error("Initialisation administrateur : échec du hachage", error?.name || "Error");
          return json({ erreur: "Initialisation impossible (hachage)", code: "SETUP_HASH" }, 500);
        }

        const result = await env.DB.prepare(`
          INSERT INTO collaborateurs
          (nom, prenom, email, mot_de_passe_hash, role, statut)
          SELECT ?, ?, ?, ?, 'administrateur', 'actif'
          WHERE NOT EXISTS (
            SELECT 1 FROM collaborateurs
            WHERE role = 'administrateur'
          )
        `).bind(
          nom,
          prenom,
          email,
          passwordHash
        ).run();

        if (result.meta.changes !== 1) {
          return json({ erreur: "Initialisation impossible" }, 409);
        }

        return json({
          success: true,
          message: "Compte administrateur créé"
        }, 201);

      } catch (error) {
        console.error("Initialisation administrateur : échec base de données", error?.name || "Error");
        return json({ erreur: "Initialisation impossible (base de données)", code: "SETUP_DB" }, 500);
      }
    }

    return json({ erreur: "Route introuvable" }, 404);
  }
};


const COOKIE = "__Host-vente360_session";
const SESSION_SECONDS = 8 * 60 * 60;
const WINDOW_SECONDS = 10 * 60;
const ROLES = new Set(["administrateur", "collaborateur"]);
const PAGE_HEADERS = {
  "Cache-Control": "no-store, private",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy": "default-src 'none'; script-src 'sha256-F3sjGkxJ/cuC0XP1dOEMpL2KcrYw6EaJuFW4CRtatwM=' 'sha256-waNOyrp0JQIxeT0rrRhawenhiyjvsz+irWzYVOGyLpk=' 'sha256-5TBFh9/w/cLjeVRjiGG4OBX8MJM0J9Im+gV3VF+np8I=' 'sha256-1Dwv036fviRqoLeexirn0hrc65PLbV/dOOzUjoRzHhw='; style-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()"
};
const nowSeconds = () => Math.floor(Date.now() / 1000);
const sessionCookie = (token, seconds = SESSION_SECONDS) =>
  `${COOKIE}=${token}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${seconds}`;
const clearCookie = () => sessionCookie("", 0);
const tokenFrom = request => {
  const matches = (request.headers.get("Cookie") || "").split(";")
    .map(v => v.trim()).filter(v => v.startsWith(COOKIE + "="));
  const value = matches.length === 1 ? matches[0].slice(COOKIE.length + 1) : "";
  return /^[a-f0-9]{64}$/.test(value) ? value : null;
};
const publicUser = row => ({
  id: row.id, nom: row.nom, prenom: row.prenom, email: row.email, role: row.role
});
const tokenHash = async token => hex(await sha256(token));

async function ensureAuthTables(db) {
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS auth_sessions (
      token_hash TEXT PRIMARY KEY NOT NULL,
      collaborateur_id INTEGER NOT NULL REFERENCES collaborateurs(id) ON DELETE CASCADE,
      credential_tag TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    )`),
    db.prepare("CREATE INDEX IF NOT EXISTS auth_sessions_expiry ON auth_sessions(expires_at)"),
    db.prepare(`CREATE TABLE IF NOT EXISTS auth_attempts (
      scope TEXT NOT NULL, window_start INTEGER NOT NULL, attempts INTEGER NOT NULL,
      PRIMARY KEY (scope, window_start)
    )`),
    db.prepare("CREATE INDEX IF NOT EXISTS auth_attempts_expiry ON auth_attempts(window_start)")
  ]);
}
async function credentialTag(hash, pepper) {
  // A session becomes invalid if the stored password or server pepper changes.
  return hex(await sha256(pepper + ":" + hash));
}
async function activeSession(request, env) {
  const token = tokenFrom(request);
  if (!token || !pepperConfigured(env)) return null;
  let row;
  try {
    row = await env.DB.prepare(`SELECT c.id, c.nom, c.prenom, c.email, c.role, c.statut,
      c.mot_de_passe_hash, s.credential_tag
      FROM auth_sessions s JOIN collaborateurs c ON c.id = s.collaborateur_id
      WHERE s.token_hash = ? AND s.expires_at > ?`).bind(await tokenHash(token), nowSeconds()).first();
  } catch (error) {
    // Before the first login, the session table may not exist yet.
    if (/no such table: (?:main\.)?auth_sessions/i.test(error?.message || "")) return null;
    throw error;
  }
  if (!row || row.statut !== "actif" || !ROLES.has(row.role)) return null;
  if (row.credential_tag !== await credentialTag(row.mot_de_passe_hash, env.PASSWORD_PEPPER)) return null;
  return publicUser(row);
}
async function loginRateLimit(request, env, email, now) {
  // Cloudflare sets CF-Connecting-IP at the edge; email and IP are never stored in cleartext.
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const scopes = await Promise.all(["ip:" + ip, "email:" + email].map(async scope =>
    hex(await sha256(env.PASSWORD_PEPPER + ":" + scope))));
  const start = Math.floor(now / WINDOW_SECONDS) * WINDOW_SECONDS;
  const result = await env.DB.batch([
    env.DB.prepare("DELETE FROM auth_attempts WHERE window_start < ?").bind(start),
    ...scopes.map(scope => env.DB.prepare(`INSERT INTO auth_attempts(scope, window_start, attempts)
      VALUES (?, ?, 1) ON CONFLICT(scope, window_start)
      DO UPDATE SET attempts = MIN(attempts + 1, 1000) RETURNING attempts`).bind(scope, start))
  ]);
  return { allowed: result.slice(1).every(r => Number(r.results?.[0]?.attempts) <= 10),
    retry: start + WINDOW_SECONDS - now };
}
async function authRoute(request, env, path) {
  const method = path === "/api/auth/session" || path === "/api/auth/collaborateurs" ? "GET" : "POST";
  if (request.method !== method) return json({ erreur: "Méthode non autorisée" }, 405, { Allow: method });
  if (!env.DB || !pepperConfigured(env)) return json({ erreur: "Service temporairement indisponible." }, 503);
  if (path === "/api/auth/session" || path === "/api/auth/collaborateurs") {
    const user = await activeSession(request, env);
    if (!user) return json({ erreur: "Connexion requise." }, 401, { "Set-Cookie": clearCookie() });
    if (path === "/api/auth/session") return json({ utilisateur: user });
    if (user.role !== "administrateur") return json({ erreur: "Accès réservé à l'administrateur." }, 403);
    const rows = await env.DB.prepare("SELECT id, nom, prenom, email, role, statut FROM collaborateurs ORDER BY nom, prenom, id LIMIT 500").all();
    return json({ collaborateurs: rows.results });
  }
  if (path === "/api/auth/logout") {
    const token = tokenFrom(request);
    if (token) {
      await env.DB.prepare("DELETE FROM auth_sessions WHERE token_hash = ?").bind(await tokenHash(token)).run();
    }
    return json({ success: true }, 200, { "Set-Cookie": clearCookie() });
  }
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json")
    return json({ erreur: "Format JSON requis." }, 415);
  let data;
  try { data = await readJson(request); }
  catch (error) { return json({ erreur: "Requête invalide." }, error?.message === "body_too_large" ? 413 : 400); }
  if (typeof data.email !== "string" || typeof data.password !== "string") return json({ erreur: "Informations invalides." }, 400);
  const email = data.email.trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      data.password.length < 1 || data.password.length > 128) return json({ erreur: "Informations invalides." }, 400);
  await ensureAuthTables(env.DB);
  const now = nowSeconds();
  const limit = await loginRateLimit(request, env, email, now);
  if (!limit.allowed) return json({ erreur: "Trop de tentatives. Réessayez dans quelques minutes." }, 429, { "Retry-After": String(limit.retry) });
  const row = await env.DB.prepare("SELECT id, nom, prenom, email, role, statut, mot_de_passe_hash FROM collaborateurs WHERE email = ? LIMIT 1").bind(email).first();
  const valid = await verifyPassword(data.password, env.PASSWORD_PEPPER, row?.mot_de_passe_hash);
  if (!valid || !row || row.statut !== "actif" || !ROLES.has(row.role))
    return json({ erreur: "Adresse e-mail ou mot de passe incorrect." }, 401);
  const token = hex(crypto.getRandomValues(new Uint8Array(32)));
  const old = tokenFrom(request);
  const statements = [env.DB.prepare("DELETE FROM auth_sessions WHERE expires_at <= ?").bind(now)];
  if (old) statements.push(env.DB.prepare("DELETE FROM auth_sessions WHERE token_hash = ?").bind(await tokenHash(old)));
  statements.push(env.DB.prepare("INSERT INTO auth_sessions(token_hash, collaborateur_id, credential_tag, expires_at) VALUES (?, ?, ?, ?)")
    .bind(await tokenHash(token), row.id, await credentialTag(row.mot_de_passe_hash, env.PASSWORD_PEPPER), now + SESSION_SECONDS));
  await env.DB.batch(statements);
  return json({ utilisateur: publicUser(row) }, 200, { "Set-Cookie": sessionCookie(token) });
}
function redirect(path) { return new Response(null, { status: 303, headers: { ...PAGE_HEADERS, Location: path } }); }
async function asset(request, env, path) {
  const url = new URL(request.url);
  url.pathname = path;
  url.search = "";
  const response = await env.ASSETS.fetch(new Request(url, { method: request.method }));
  const headers = new Headers(response.headers);
  for (const [k,v] of Object.entries(PAGE_HEADERS)) headers.set(k,v);
  // No conditional cache reuse when a different user signs in.
  headers.delete("ETag");
  headers.delete("Last-Modified");
  return new Response(response.body, { status: response.status, headers });
}
async function servePage(request, env, path) {
  if (!["GET", "HEAD"].includes(request.method)) return new Response("Méthode non autorisée", { status: 405, headers: PAGE_HEADERS });
  if (path === "/login" || path === "/login.html") {
    const user = await activeSession(request, env);
    if (user) return redirect("/");
    return asset(request, env, "/login.html");
  }
  if (path === "/setup-admin" || path === "/setup-admin.html") {
    const existing = await env.DB.prepare("SELECT id FROM collaborateurs WHERE role = 'administrateur' LIMIT 1").first();
    if (existing) return redirect("/login");
    return asset(request, env, "/setup-admin.html");
  }
  if (["/", "/index", "/index.html", "/collaborateur", "/collaborateur.html"].includes(path)) {
    const user = await activeSession(request, env);
    if (!user) return redirect("/login");
    if (user.role === "collaborateur") return asset(request, env, "/collaborateur.html");
    if (path.startsWith("/collaborateur")) return redirect("/");
    return asset(request, env, "/index.html");
  }
  return new Response("Page introuvable", { status: 404, headers: PAGE_HEADERS });
}
