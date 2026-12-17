// ========================================================
// CORREOS (recuperación de contraseña y aviso de cuenta eliminada)
// Se envían con la API HTTP de un proveedor (no por SMTP: Render bloquea esos puertos en el plan gratis).
// Proveedores: Resend o Brevo. Se usa el que tenga su llave en las variables de Render:
//   RESEND_API_KEY  o  BREVO_API_KEY
//   MAIL_FROM       correo remitente ya verificado en el proveedor (obligatorio)
//   MAIL_FROM_NAME  nombre que verá la persona (opcional)
// Sin esas variables la aplicación funciona igual; solo la recuperación automática queda apagada.
// ========================================================

export type MailMessage = { to: string; subject: string; text: string; html: string };
export type MailConfig = {
  provider: "resend" | "brevo";
  apiKey: string;
  fromEmail: string;
  fromName: string;
};
export type MailResult = { ok: true } | { ok: false; error: string };

type Env = Record<string, string | undefined>;

const EMAIL_RE = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/;

export function mailConfig(env: Env = process.env): MailConfig | null {
  const fromEmail = env.MAIL_FROM?.trim();
  if (!fromEmail || !EMAIL_RE.test(fromEmail)) return null;

  const fromName = (env.MAIL_FROM_NAME?.trim() || "JCV CHAT FĀNYÌ").replace(/[\r\n"<>]/g, "").slice(0, 80);
  const wanted = env.MAIL_PROVIDER?.trim().toLowerCase();
  const resend = env.RESEND_API_KEY?.trim();
  const brevo = env.BREVO_API_KEY?.trim();

  if ((wanted === "resend" || !wanted) && resend) return { provider: "resend", apiKey: resend, fromEmail, fromName };
  if ((wanted === "brevo" || !wanted) && brevo) return { provider: "brevo", apiKey: brevo, fromEmail, fromName };
  return null;
}

export function isMailConfigured(env: Env = process.env): boolean {
  return mailConfig(env) !== null;
}

export function buildProviderRequest(cfg: MailConfig, msg: MailMessage) {
  if (cfg.provider === "resend") {
    return {
      url: "https://api.resend.com/emails",
      headers: { Authorization: `Bearer ${cfg.apiKey}`, "Content-Type": "application/json" },
      body: {
        from: `${cfg.fromName} <${cfg.fromEmail}>`,
        to: [msg.to],
        subject: msg.subject,
        html: msg.html,
        text: msg.text,
      },
    };
  }

  // Brevo acepta un solo tipo de cuerpo por envío: se manda el HTML.
  return {
    url: "https://api.brevo.com/v3/smtp/email",
    headers: { "api-key": cfg.apiKey, "Content-Type": "application/json", Accept: "application/json" },
    body: {
      sender: { name: cfg.fromName, email: cfg.fromEmail },
      to: [{ email: msg.to }],
      subject: msg.subject,
      htmlContent: msg.html,
    },
  };
}

// Los mensajes de error de los proveedores pueden traer correos: no se guardan en los registros.
const redact = (s: string) => s.replace(/[^\s@<>"']+@[^\s@<>"']+/g, "[correo]").slice(0, 300);

export async function sendMail(
  msg: MailMessage,
  env: Env = process.env,
  fetchImpl: typeof fetch = fetch,
  baseOverride?: string
): Promise<MailResult> {
  const cfg = mailConfig(env);
  if (!cfg) return { ok: false, error: "El envío de correos no está configurado." };
  if (!EMAIL_RE.test(msg.to)) return { ok: false, error: "Correo de destino inválido." };

  const req = buildProviderRequest(cfg, msg);
  try {
    const res = await fetchImpl(baseOverride ?? req.url, {
      method: "POST",
      headers: req.headers,
      body: JSON.stringify(req.body),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      const detail = redact(await res.text().catch(() => ""));
      console.error(`[correo] ${cfg.provider} respondió ${res.status}: ${detail}`);
      return { ok: false, error: `El proveedor de correo respondió ${res.status}.` };
    }
    return { ok: true };
  } catch (error) {
    console.error(`[correo] no se pudo enviar con ${cfg.provider}:`, error instanceof Error ? error.name : "error");
    return { ok: false, error: "No se pudo contactar al proveedor de correo." };
  }
}
