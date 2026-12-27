export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // Vérification de la connexion D1
    if (url.pathname === "/api/status") {
      if (!env.DB) {
        return Response.json(
          {
            application: "VENTE 360",
            database: "non connectée"
          },
          { status: 503 }
        );
      }

      try {
        await env.DB.prepare("SELECT 1").first();

        return Response.json({
          application: "VENTE 360",
          database: "connectée"
        });
      } catch (error) {
        return Response.json(
          {
            application: "VENTE 360",
            database: "erreur de connexion"
          },
          { status: 503 }
        );
      }
    }

    // Les autres routes restent indisponibles
    return new Response("Route introuvable", {
      status: 404
    });
  }
};
