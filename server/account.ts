import { Router } from "express";
import rateLimit from "express-rate-limit";
import { asyncHandler } from "../http";
import { clearRefreshCookie, requireAuth } from "../security";
import { validateDeleteRequest } from "../account-rules";
import { deleteAccount } from "../account-service";
import { accountDeletedEmail } from "../mail-templates";
import { isMailConfigured, sendMail } from "../mailer";

export const accountRouter = Router();

accountRouter.use(requireAuth);

const deleteLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Demasiados intentos. Espera unos minutos." },
});

// POST (y no DELETE) porque algunos servicios intermedios quitan el cuerpo de las peticiones DELETE.
accountRouter.post(
  "/delete",
  deleteLimiter,
  asyncHandler(async (req, res) => {
    const input = validateDeleteRequest(req.body);
    if (input.ok === false) {
      res.status(400).json({ error: input.error });
      return;
    }

    const result = await deleteAccount(req.user!.id, input.password);
    if (result.ok === false) {
      // La contraseña incorrecta es 403 (no 401): un 401 haría que la app intente renovar la sesión.
      const map = {
        not_found: [404, "No encontramos tu cuenta."],
        bad_password: [403, "Contraseña incorrecta."],
        in_org: [409, "Tu cuenta pertenece a una empresa. Escribe a soporte para eliminarla."],
        last_admin: [409, "Eres el único administrador. Nombra a otro antes de eliminar tu cuenta."],
      } as const;
      const [status, error] = map[result.error];
      res.status(status).json({ error });
      return;
    }

    // Cierra la sesión del navegador y le pide que borre cookies, almacenamiento y caché de este sitio.
    clearRefreshCookie(res);
    res.setHeader("Clear-Site-Data", '"cookies", "storage", "cache"');
    res.status(200).json({ message: "Tu cuenta y tus datos se eliminaron." });

    if (isMailConfigured()) {
      sendMail({ to: result.email, ...accountDeletedEmail({ name: result.name }) }).catch(() => {});
    }
  })
);
