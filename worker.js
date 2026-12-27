export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // Vérification de la connexion D1
    if (url.pathname === "/api/status") {
      try {
        await env.DB.prepare("SELECT 1").first();

        return Response.json({
          application: "VENTE 360",
          database: "connectée"
        });
      } catch {
        return Response.json(
          { database: "erreur de connexion" },
          { status: 503 }
        );
      }
    }

    // Vérification de la préparation de l'authentification
    if (url.pathname === "/api/auth/setup-status") {
      if (request.method !== "GET") {
        return new Response("Méthode non autorisée", {
          status: 405
        });
      }

      try {
        const result = await env.DB.prepare(
          "SELECT COUNT(*) AS total FROM collaborateurs WHERE role = 'administrateur'"
        ).first();

        return Response.json({
          application: "VENTE 360",
          administrateur_existant: Number(result.total) > 0,
          authentification: "en préparation"
        });
      } catch {
        return Response.json(
          { erreur: "Vérification impossible" },
          { status: 503 }
        );
      }
    }

    return new Response("Route introuvable", {
      status: 404
    });
  }
};
