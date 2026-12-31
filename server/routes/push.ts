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

// -------------------- Diagnóstico de avisos --------------------

const testLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 12,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  keyGenerator: (req) => req.user?.id ?? req.ip ?? "unknown",
  message: { error: "Demasiadas pruebas de avisos. Inténtalo más tarde." },
});

type TestResult = { at: string; devices: number; sent: number; failed: number; removed: number; errors: string[]; ready: boolean };
const lastTests = new Map<string, TestResult>();

async function runTest(userId: string): Promise<TestResult> {
  const r = await pushService.notifyTest(userId);
  const result: TestResult = {
    at: new Date().toISOString(),
    devices: r.devices,
    sent: r.sent,
    failed: r.failed,
    removed: r.removed,
    errors: r.errors,
    ready: r.ready,
  };
  if (lastTests.size > 500) lastTests.clear();
  lastTests.set(userId, result);
  return result;
}

// ¿Qué aparatos tiene el servidor para esta cuenta?
pushRouter.get(
  "/status",
  asyncHandler(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const endpoint = typeof req.query.endpoint === "string" ? req.query.endpoint : null;
    res.status(200).json({
      serverReady: Boolean(await pushService.getPublicKey()),
      devices: await pushService.listDevices(req.user!.id),
      // Solo si el aparato manda su dirección: ¿está ligado a esta cuenta?
      thisDevice: endpoint ? await pushService.checkDevice(req.user!.id, endpoint) : null,
    });
  })
);

// Aviso de prueba. Con `delaySeconds` (1 a 15) se envía después, para dar tiempo de cerrar la aplicación:
// si la aplicación está a la vista el aviso no se muestra (ya suena dentro de ella).
pushRouter.post(
  "/test",
  testLimiter,
  asyncHandler(async (req, res) => {
    const raw = Number(req.body?.delaySeconds ?? 0);
    const delay = Number.isInteger(raw) ? Math.min(15, Math.max(0, raw)) : 0;

    if (delay === 0) {
      res.status(200).json(await runTest(req.user!.id));
      return;
    }

    lastTests.delete(req.user!.id);
    const userId = req.user!.id;
    setTimeout(() => {
      runTest(userId).catch((error) => console.error("[push] prueba fallida:", error instanceof Error ? error.message : error));
    }, delay * 1000).unref();
    res.status(202).json({ delaySeconds: delay });
  })
);

// Resultado de la última prueba (null si aún no termina).
pushRouter.get(
  "/test",
  asyncHandler(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json({ result: lastTests.get(req.user!.id) ?? null });
  })
);
