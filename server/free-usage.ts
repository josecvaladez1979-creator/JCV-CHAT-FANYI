// ========================================================
// USO GRATIS DE ADMINISTRADOR
// Una cuenta con rol ADMIN no paga traducciones (texto y audio), llamadas ni videollamadas:
// no se le descuenta saldo y nunca se le dice "saldo insuficiente".
// Para PROBAR el cobro con tu cuenta de administrador, pon ADMIN_FREE_USAGE=off en Render:
// entonces paga como cualquier persona.
// Para probar con cuentas normales, regálales saldo desde la página de administración.
// ========================================================

type Env = Record<string, string | undefined>;

export const FREE_USAGE_TX = "free-usage";

export function hasFreeUsageRole(role: string | null | undefined, env: Env = process.env): boolean {
  if (role !== "ADMIN") return false;
  const flag = env.ADMIN_FREE_USAGE?.trim().toLowerCase();
  return !(flag === "off" || flag === "false" || flag === "0" || flag === "no");
}
