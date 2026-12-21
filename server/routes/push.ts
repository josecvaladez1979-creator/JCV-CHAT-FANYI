import { Router } from "express";
import rateLimit from "express-rate-limit";
import { asyncHandler } from "../http";
import { parseSubscription } from "../push-rules";
import { pushService } from "../push-service";
import { requireAuth } from "../security";

export const pushRouter = Router();
pushRouter.use(requireAuth);

const limiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 40,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  keyGenerator: (req) => req.user?.id ?? req.ip ?? "unknown",
  message: { error: "Demasiados cambios en tus avisos. Inténtalo más tarde." },
});

// La llave pública no es secreta: el navegador la necesita para suscribirse.
pushRouter.get(
  "/public-key",
  asyncHandler(async (_req, res) => {
    const publicKey = await pushService.getPublicKey();
    if (!publicKey) {
      res.status(503).json({ error: "Los avisos con la aplicación cerrada no están disponibles por ahora." });
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json({ publicKey });
  })
);

pushRouter.post(
  "/subscribe",
  limiter,
  asyncHandler(async (req, res) => {
    const parsed = parseSubscription(req.body?.subscription);
    if (parsed.ok === false) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    await pushService.saveSubscription(
      req.user!.id,
      parsed.value,
      String(req.get("user-agent") ?? "").slice(0, 200)
    );
    res.status(204).end();
  })
);

pushRouter.post(
  "/unsubscribe",
  limiter,
  asyncHandler(async (req, res) => {
    const endpoint = req.body?.endpoint;
    if (typeof endpoint !== "string" || endpoint.length === 0 || endpoint.length > 2048) {
      res.status(400).json({ error: "Falta la dirección del aviso." });
      return;
    }
    await pushService.removeSubscription(req.user!.id, endpoint);
    res.status(204).end();
  })
);
