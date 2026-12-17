import type { MailMessage } from "./mailer";

// Textos de los correos. Todo lo que viene de una persona (su nombre) se escapa antes de ir en HTML.
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const shell = (inner: string) => `<!doctype html>
<html lang="es"><body style="margin:0;padding:24px;background:#f1f5f9;font-family:Arial,Helvetica,sans-serif;color:#0f172a">
<div style="max-width:480px;margin:0 auto;background:#ffffff;border-radius:16px;padding:28px">
<p style="margin:0 0 18px;font-size:13px;font-weight:bold;color:#4f46e5;letter-spacing:.04em">JCV CHAT FĀNYÌ</p>
${inner}
</div></body></html>`;

export function recoveryEmail(input: { name: string; link: string; minutes: number }): Omit<MailMessage, "to"> {
  const name = (input.name || "").trim().slice(0, 60) || "hola";
  const text = [
    `Hola ${name},`,
    "",
    "Recibimos una solicitud para cambiar la contraseña de tu cuenta.",
    "Abre este enlace para elegir una contraseña nueva:",
    input.link,
    "",
    `El enlace sirve una sola vez y vence en ${input.minutes} minutos.`,
    "Si no fuiste tú, ignora este mensaje: tu contraseña no cambia. Nunca te pediremos tu contraseña.",
  ].join("\n");

  const safeLink = escapeHtml(input.link);
  const html = shell(`
<h1 style="margin:0 0 12px;font-size:20px">Cambia tu contraseña</h1>
<p style="margin:0 0 16px;font-size:14px;line-height:1.5">Hola ${escapeHtml(name)}, recibimos una solicitud para cambiar la contraseña de tu cuenta.</p>
<p style="margin:0 0 20px"><a href="${safeLink}" style="display:inline-block;background:#4f46e5;color:#ffffff;text-decoration:none;font-weight:bold;font-size:14px;padding:12px 22px;border-radius:12px">Elegir contraseña nueva</a></p>
<p style="margin:0 0 6px;font-size:12px;color:#475569">Si el botón no funciona, copia este enlace en tu navegador:</p>
<p style="margin:0 0 18px;font-size:12px;word-break:break-all;color:#4f46e5">${safeLink}</p>
<p style="margin:0;font-size:12px;line-height:1.5;color:#475569">El enlace sirve una sola vez y vence en ${input.minutes} minutos. Si no fuiste tú, ignora este mensaje: tu contraseña no cambia. Nunca te pediremos tu contraseña.</p>`);

  return { subject: "Cambia tu contraseña de JCV CHAT FĀNYÌ", text, html };
}

export function accountDeletedEmail(input: { name: string }): Omit<MailMessage, "to"> {
  const name = (input.name || "").trim().slice(0, 60) || "hola";
  const text = [
    `Hola ${name},`,
    "",
    "Tu cuenta de JCV CHAT FĀNYÌ y tus mensajes se eliminaron.",
    "Se conservan únicamente los registros de pagos y facturas que la ley nos obliga a guardar, sin vínculo con una cuenta.",
    "Si no fuiste tú, escríbenos de inmediato.",
  ].join("\n");
  const html = shell(`
<h1 style="margin:0 0 12px;font-size:20px">Tu cuenta se eliminó</h1>
<p style="margin:0 0 12px;font-size:14px;line-height:1.5">Hola ${escapeHtml(name)}, tu cuenta y tus mensajes se eliminaron.</p>
<p style="margin:0 0 12px;font-size:14px;line-height:1.5">Se conservan únicamente los registros de pagos y facturas que la ley nos obliga a guardar, sin vínculo con una cuenta.</p>
<p style="margin:0;font-size:12px;color:#475569">Si no fuiste tú, escríbenos de inmediato.</p>`);
  return { subject: "Tu cuenta de JCV CHAT FĀNYÌ se eliminó", text, html };
}
