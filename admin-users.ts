import crypto from "node:crypto";
import { Router } from "express";
import rateLimit from "express-rate-limit";
import { asyncHandler } from "../http";
import { messageStats, purgeOlderThan } from "../message-retention";
import { createRecoveryLink } from "../recovery-service";
import { requireAdmin } from "../security";
import { prisma } from "../db";
import { creditWallet, getWalletState, hasFreeUsage } from "../wallet";
import { parseGrantInput, parseModelOverride } from "../admin-rules";
import { normalizeEmailInput } from "../recovery-rules";
import { LANGUAGE_NAMES, languageName } from "../chat-rules";
import {
  configuredModels,
  isDedicatedMtModel,
  listProviderModels,
  translateDiagnosed,
  translationAvailable,
} from "../translation-provider";

// Rutas de administrador: recuperar cuentas, limpiar mensajes, regalar saldo y probar modelos de traducción.
export const adminUsersRouter = Router();

const adminLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 30,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  keyGenerator: (req) => req.user?.id ?? req.ip ?? "unknown",
  message: { error: "Demasiadas acciones de administrador. Espera un poco." },
});

function baseUrl(req: { protocol: string; get(name: string): string | undefined }): string {
  return process.env.APP_URL?.trim() || `${req.protocol}://${req.get("host")}`;
}

adminUsersRouter.post(
  "/users/recovery-link",
  requireAdmin,
  adminLimiter,
  asyncHandler(async (req, res) => {
    const email =
      typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase().slice(0, 254) : "";
    if (!email || !email.includes("@")) {
      res.status(400).json({ error: "Escribe el correo con el que se registró la cuenta." });
      return;
    }

    const result = await createRecoveryLink({
      email,
      adminId: req.user!.id,
      baseUrl: baseUrl(req),
    });

    if (!result.ok) {
      res.status(404).json({ error: "No existe una cuenta con ese correo." });
      return;
    }

    console.log(`[admin] enlace de recuperación generado (administrador ${req.user!.id.slice(0, 6)}…)`);
    res.setHeader("Cache-Control", "no-store");
    res.status(201).json({
      link: result.link,
      expiresAt: result.expiresAt.toISOString(),
      email: result.email,
      name: result.name,
    });
  })
);

adminUsersRouter.get(
  "/messages/stats",
  requireAdmin,
  adminLimiter,
  asyncHandler(async (req, res) => {
    const days = Number(req.query.days);
    const stats = await messageStats({
      days: Number.isInteger(days) && days >= 1 && days <= 3650 ? days : undefined,
    });
    res.status(200).json(stats);
  })
);

adminUsersRouter.post(
  "/messages/purge",
  requireAdmin,
  adminLimiter,
  asyncHandler(async (req, res) => {
    const days = Number(req.body?.days);
    if (!Number.isInteger(days) || days < 1 || days > 3650) {
      res.status(400).json({ error: "Los días deben ser un número entero entre 1 y 3650." });
      return;
    }
    if (req.body?.confirm !== true) {
      res.status(400).json({ error: "Falta la confirmación del borrado." });
      return;
    }

    const result = await purgeOlderThan(days);
    console.log(`[admin] borrado manual: ${result.deleted} mensaje(s) con más de ${days} días`);
    res.status(200).json(result);
  })
);

// -------------------- Saldo de cuentas --------------------

adminUsersRouter.get(
  "/users/wallet",
  requireAdmin,
  adminLimiter,
  asyncHandler(async (req, res) => {
    const email = normalizeEmailInput(req.query.email);
    if (!email) {
      res.status(400).json({ error: "Escribe el correo de la cuenta." });
      return;
    }
    const user = await prisma.user.findUnique({ where: { email }, select: { id: true, name: true, email: true } });
    if (!user) {
      res.status(404).json({ error: "No existe una cuenta con ese correo." });
      return;
    }

    const state = await getWalletState(user.id);
    res.status(200).json({
      name: user.name,
      email: user.email,
      balanceCents: state.balanceCents,
      expiresAt: state.expiresAt ? state.expiresAt.toISOString() : null,
      freeUsage: await hasFreeUsage(user.id),
    });
  })
);

// Regalar saldo a una cuenta (por ejemplo, para probar la aplicación). Queda en el libro de movimientos
// como un AJUSTE hecho por ti, con tu nota. Máximo $1,000 por regalo.
adminUsersRouter.post(
  "/users/credit",
  requireAdmin,
  adminLimiter,
  asyncHandler(async (req, res) => {
    const input = parseGrantInput(req.body);
    if (input.ok === false) {
      res.status(400).json({ error: input.error });
      return;
    }

    const user = await prisma.user.findUnique({
      where: { email: input.email },
      select: { id: true, name: true, email: true },
    });
    if (!user) {
      res.status(404).json({ error: "No existe una cuenta con ese correo." });
      return;
    }

    const result = await creditWallet({
      userId: user.id,
      amountCents: input.amountCents,
      type: "ADJUSTMENT",
      provider: "ADMIN",
      providerRef: `admin-grant:${crypto.randomUUID()}`,
      validityDays: input.validityDays,
      metadata: { grantedBy: req.user!.id, note: input.note },
    });

    console.log(
      `[admin] saldo regalado: ${input.amountCents} centavos a la cuenta ${user.id.slice(0, 6)}… (administrador ${req.user!.id.slice(0, 6)}…)`
    );
    res.status(201).json({
      name: user.name,
      email: user.email,
      amountCents: input.amountCents,
      balanceCents: result.balanceCents,
      validityDays: input.validityDays,
    });
  })
);

// -------------------- Laboratorio de traducción --------------------

const labLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 15,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  keyGenerator: (req) => req.user?.id ?? req.ip ?? "unknown",
  message: { error: "Demasiadas pruebas de traducción. Espera un poco." },
});

// Modelos de texto que tiene tu cuenta del proveedor, y cuáles usa la app hoy.
adminUsersRouter.get(
  "/translation/models",
  requireAdmin,
  labLimiter,
  asyncHandler(async (_req, res) => {
    const { primary, fallback } = configuredModels();
    const models = await listProviderModels();
    if (models === null) {
      res.status(502).json({ error: "No se pudo consultar la lista de modelos. Revisa SILICONFLOW_API_KEY." });
      return;
    }
    res.status(200).json({
      primary,
      fallback,
      models: models.slice(0, 400).map((id) => ({ id, dedicated: isDedicatedMtModel(id) })),
    });
  })
);

// Traduce una frase a los demás idiomas con el modelo elegido (o con los configurados) para comparar calidad.
adminUsersRouter.post(
  "/translation/test",
  requireAdmin,
  labLimiter,
  asyncHandler(async (req, res) => {
    if (!translationAvailable()) {
      res.status(503).json({ error: "La traducción no está configurada (FEATURE_TRANSLATION, SILICONFLOW_API_KEY y TEXT_MODEL)." });
      return;
    }

    const text = typeof req.body?.text === "string" ? req.body.text.trim() : "";
    if (text.length < 1 || text.length > 300) {
      res.status(400).json({ error: "Escribe una frase de 1 a 300 caracteres." });
      return;
    }
    const source = typeof req.body?.source === "string" && req.body.source in LANGUAGE_NAMES ? req.body.source : "es";
    const model = parseModelOverride(req.body?.model);
    if (model === null) {
      res.status(400).json({ error: "El nombre del modelo no es válido." });
      return;
    }

    const targets = Object.keys(LANGUAGE_NAMES).filter((code) => code !== source);
    const results: { code: string; name: string; text: string | null; ms: number | null; model: string | null; error: string | null }[] = [];
    let next = 0;
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        while (next < targets.length) {
          const code = targets[next++];
          const d = await translateDiagnosed({ source: languageName(source), target: languageName(code), text, model });
          results.push({
            code,
            name: languageName(code),
            text: d.result?.text ?? null,
            ms: d.result?.ms ?? null,
            model: d.result?.model ?? null,
            error: d.result ? null : d.reasons.join(" · "),
          });
        }
      })
    );
    results.sort((a, b) => targets.indexOf(a.code) - targets.indexOf(b.code));

    res.status(200).json({ source, results, ...configuredModels() });
  })
);
