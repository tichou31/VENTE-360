// Cloudflare Workers limits native PBKDF2 to 100,000 iterations.
// Additional protection: a separate 256-bit server-side pepper (never in D1 or Git).
const ITERATIONS = 100000;
const MAX_BODY_BYTES = 4096;
const encoder = new TextEncoder();
const pepperConfigured = env =>
  typeof env.PASSWORD_PEPPER === "string" && /^[0-9a-f]{64}$/i.test(env.PASSWORD_PEPPER);

function json(data, status = 200) {
  return Response.json(data, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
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

async function hashPassword(password, pepper) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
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
  return ["pbkdf2_sha256_hmac_v1", ITERATIONS, hex(salt), hex(new Uint8Array(mac))].join("$");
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
          authentification: "en préparation",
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
