const ITERATIONS = 310000;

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
  const data = new TextEncoder().encode(value);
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

async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );

  const result = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt,
      iterations: ITERATIONS,
      hash: "SHA-256"
    },
    key,
    256
  );

  return `pbkdf2_sha256$${ITERATIONS}$${hex(salt)}$${hex(new Uint8Array(result))}`;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/status") {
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
          authentification: "en préparation"
        });
      } catch {
        return json({ erreur: "Vérification impossible" }, 503);
      }
    }

    if (url.pathname === "/api/auth/setup-admin") {
      if (request.method !== "POST") {
        return json({ erreur: "Méthode non autorisée" }, 405);
      }

      if (!env.DB || !env.ADMIN_SETUP_SECRET) {
        return json({ erreur: "Configuration incomplète" }, 503);
      }

      if (
        !request.headers.get("content-type")
          ?.toLowerCase().startsWith("application/json")
      ) {
        return json({ erreur: "Format JSON requis" }, 415);
      }

      const length = Number(
        request.headers.get("content-length") || 0
      );

      if (length > 4096) {
        return json({ erreur: "Requête trop volumineuse" }, 413);
      }

      let data;

      try {
        const raw = await request.text();

        if (raw.length > 4096) {
          return json({ erreur: "Requête trop volumineuse" }, 413);
        }

        data = JSON.parse(raw);
      } catch {
        return json({ erreur: "Données invalides" }, 400);
      }

      const nom = String(data.nom || "").trim();
      const prenom = String(data.prenom || "").trim();
      const email = String(data.email || "").trim().toLowerCase();
      const password = String(data.password || "");
      const secret = String(data.secret || "");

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

        const passwordHash = await hashPassword(password);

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
  console.error("Erreur création administrateur :", error);
  return json({ erreur: "Initialisation impossible" }, 500);
}
      }
    }

    return json({ erreur: "Route introuvable" }, 404);
  }
};
