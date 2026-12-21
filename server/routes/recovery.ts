import { Router } from "express";
import rateLimit from "express-rate-limit";
import { asyncHandler } from "../http";
import { RECOVERY_RESPONSE_MESSAGE, normalizeEmailInput, validateNewPassword } from "../recovery-rules";
import { requestRecoveryByEmail, resetPasswordWithToken } from "../recovery-service";
import { isMailConfigured, sendMail } from "../mailer";

// Ruta pública: la usa quien recibe el enlace de recuperación.
export const recoveryRouter = Router();

const resetLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Demasiados intentos. Espera unos minutos." },
});

const forgotLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Demasiados intentos. Espera unos minutos." },
});

// La persona escribe su correo y recibe el enlace en su bandeja. La respuesta es siempre la misma,
// esté o no registrado el correo, y el trabajo se hace después de responder (mismo tiempo en ambos casos).
recoveryRouter.post(
  "/forgot-password",
  forgotLimiter,
  asyncHandler(async (req, res) => {
    const email = normalizeEmailInput(req.body?.email);
    if (!email) {
      res.status(400).json({ error: "Escribe un correo válido." });
      return;
    }

    // Los enlaces usan SIEMPRE APP_URL: si salieran de la cabecera Host, alguien podría hacer que el
    // correo apunte a su propio sitio.
    const baseUrl = process.env.APP_URL?.trim();
    if (!baseUrl || !isMailConfigured()) {
      console.error("[recuperación] faltan APP_URL o la configuración de correo; no se envió nada.");
      res.status(503).json({ error: "La recuperación automática no está disponible por ahora. Escribe a soporte." });
      return;
    }

    res.status(202).json({ message: RECOVERY_RESPONSE_MESSAGE });

    requestRecoveryByEmail({ email, baseUrl, send: (msg) => sendMail(msg) })
      .then((outcome) => {
        if (outcome === "failed") console.error("[recuperación] el correo no pudo enviarse.");
      })
      .catch((error) => console.error("[recuperación] error:", error instanceof Error ? error.message : error));
  })
);

recoveryRouter.post(
  "/reset-password",
  resetLimiter,
  asyncHandler(async (req, res) => {
    const password = validateNewPassword(req.body?.password);
    if (password.ok === false) {
      res.status(400).json({ error: password.error });
      return;
    }

    const outcome = await resetPasswordWithToken(req.body?.token, password.value);
    if (outcome !== "ok") {
      res.status(400).json({ error: "El enlace no es válido o ya venció. Pide uno nuevo desde \"¿Olvidaste tu contraseña?\"." });
      return;
    }

    res.status(200).json({ message: "Tu contraseña se cambió. Ya puedes iniciar sesión." });
  })
);
