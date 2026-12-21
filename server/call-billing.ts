import { TARIFFS } from "./catalog";
import { CallRecord, CallRegistry, CallType, MAX_CALL_MS } from "./call-rules";

// ========================================================
// COBRO DE LLAMADAS Y VIDEOLLAMADAS
// Paga quien llama, por MINUTO INICIADO y por adelantado:
//  · para llamar hace falta saldo para al menos un minuto;
//  · al contestar la otra persona se descuenta el primer minuto;
//  · cada minuto siguiente se descuenta justo cuando empieza;
//  · si no alcanza el saldo, la llamada termina y se avisa a los dos;
//  · si la llamada dura menos de 10 segundos (se cayó o colgaron al instante) el primer minuto se devuelve.
// Tarifas de catálogo (misma lengua): voz 1.00 MXN/min, video 2.00 MXN/min. La traducción en vivo no existe
// todavía, así que las tarifas "traducida" de llamadas no se usan.
// Nota honesta: el audio y el video van de teléfono a teléfono; el servidor no puede cortarlos a la fuerza.
// Una aplicación honesta cuelga cuando el servidor lo ordena.
// ========================================================

// Interruptor: false = llamadas gratis (no se revisa ni se descuenta saldo).
export const CALL_BILLING_ENABLED = true;

export const BILLING_TICK_MS = 5_000;
export const FREE_IF_SHORTER_MS = 10_000;
export const DISCONNECT_GRACE_MS = 60_000;
const MAX_CATCH_UP_PER_TICK = 3;

export function callRateCentsPerMin(type: CallType): number {
  return type === "video" ? TARIFFS.videoSameLanguageCentsPerMin : TARIFFS.callSameLanguageCentsPerMin;
}

// Minutos que ya se deben pagar al instante `now` (el minuto 1 empieza al contestar).
export function minutesDue(acceptedAt: number, now: number): number {
  return Math.max(1, Math.floor((now - acceptedAt) / 60_000) + 1);
}

export function formatMXN(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

export type EndReason = "no_balance" | "disconnected" | "time_limit" | "billing_error";
type Feature = "VOICE_CALL" | "VIDEO_CALL";

export interface BillingPorts {
  debit(
    userId: string,
    cents: number,
    feature: Feature,
    meta: Record<string, unknown>
  ): Promise<{ ok: true; transactionId: string; balanceCents: number; free?: boolean } | { ok: false }>;
  refund(transactionId: string): Promise<unknown>;
  balance(userId: string): Promise<number>;
  online(userId: string): boolean;
  notify(userId: string, payload: Record<string, unknown>): void;
}

export class CallBiller {
  constructor(
    private readonly registry: CallRegistry,
    private readonly ports: BillingPorts,
    private readonly now: () => number = Date.now,
    private readonly enabled: boolean = CALL_BILLING_ENABLED
  ) {}

  // ¿Alcanza para al menos el primer minuto? (se revisa antes de hacer sonar a nadie)
  async canStart(
    callerId: string,
    type: CallType
  ): Promise<{ ok: boolean; rateCentsPerMin: number; balanceCents: number }> {
    const rate = callRateCentsPerMin(type);
    if (!this.enabled) return { ok: true, rateCentsPerMin: rate, balanceCents: 0 };
    const balance = await this.ports.balance(callerId);
    return { ok: balance >= rate, rateCentsPerMin: rate, balanceCents: balance };
  }

  // La otra persona contestó: se descuenta el primer minuto. Si no se puede, la llamada no empieza.
  async onAccepted(call: CallRecord): Promise<{ ok: true } | { ok: false; reason: "no_balance" | "billing_error" }> {
    if (!this.enabled) return { ok: true };
    try {
      return (await this.charge(call)) ? { ok: true } : { ok: false, reason: "no_balance" };
    } catch (error) {
      console.error("[cobro] error al cobrar el primer minuto:", error instanceof Error ? error.message : error);
      return { ok: false, reason: "billing_error" };
    }
  }

  // Se llama cada BILLING_TICK_MS: cobra el minuto que empieza, vigila la conexión y el tiempo máximo.
  async tick(): Promise<void> {
    for (const call of this.registry.accepted()) {
      if (call.busy) continue;
      const t = this.now();

      if (t - call.createdAt > MAX_CALL_MS) {
        await this.finish(call, "time_limit");
        continue;
      }

      // Si alguno de los dos lleva demasiado sin conexión, la llamada ya no existe: no se sigue cobrando.
      if (this.ports.online(call.callerId) && this.ports.online(call.calleeId)) {
        call.offlineSince = null;
      } else {
        call.offlineSince ??= t;
        if (t - call.offlineSince > DISCONNECT_GRACE_MS) {
          await this.finish(call, "disconnected");
          continue;
        }
      }

      if (!this.enabled || call.acceptedAt === null) continue;

      for (let i = 0; i < MAX_CATCH_UP_PER_TICK; i++) {
        if (call.billedMinutes >= minutesDue(call.acceptedAt, this.now())) break;
        let paid = false;
        try {
          paid = await this.charge(call);
        } catch (error) {
          // Falla técnica (base de datos): no se corta la llamada; se reintenta en el siguiente ciclo.
          console.error("[cobro] error al cobrar un minuto:", error instanceof Error ? error.message : error);
          break;
        }
        if (!this.registry.get(call.id)) break; // la llamada terminó mientras se cobraba
        if (!paid) {
          await this.finish(call, "no_balance");
          break;
        }
      }
    }
  }

  // La llamada terminó (colgó alguien): si duró menos de 10 s y solo se cobró el primer minuto, se devuelve.
  async settle(call: CallRecord): Promise<void> {
    if (!this.enabled) return;
    if (
      call.firstChargeTxId &&
      call.billedMinutes === 1 &&
      call.acceptedAt !== null &&
      this.now() - call.acceptedAt < FREE_IF_SHORTER_MS
    ) {
      const txId = call.firstChargeTxId;
      call.firstChargeTxId = null;
      await this.ports.refund(txId).catch((error) =>
        console.error("[cobro] no se pudo devolver el primer minuto:", error instanceof Error ? error.message : error)
      );
    }
  }

  // Termina la llamada por decisión del servidor y avisa a las dos personas.
  async finish(call: CallRecord, reason: EndReason): Promise<void> {
    this.registry.discard(call.id);
    const payload = { signalType: "call_ended", callId: call.id, senderId: "system", reason };
    this.ports.notify(call.callerId, payload);
    this.ports.notify(call.calleeId, payload);
    await this.settle(call);
  }

  // Descuenta un minuto a quien llamó. true = cobrado; false = no alcanza el saldo.
  private async charge(call: CallRecord): Promise<boolean> {
    const rate = callRateCentsPerMin(call.type);
    const minute = call.billedMinutes + 1;
    call.busy = true;
    try {
      const result = await this.ports.debit(call.callerId, rate, call.type === "video" ? "VIDEO_CALL" : "VOICE_CALL", {
        callId: call.id,
        minute,
        type: call.type,
      });
      if (result.ok === false) return false;

      call.billedMinutes = minute;
      if (minute === 1) call.firstChargeTxId = result.transactionId;

      this.ports.notify(call.callerId, {
        signalType: "call_billing",
        callId: call.id,
        senderId: "system",
        minute,
        chargedCents: rate,
        rateCentsPerMin: rate,
        balanceCents: result.balanceCents,
        free: Boolean(result.free),
        canCoverNext: Boolean(result.free) || result.balanceCents >= rate,
      });
      return true;
    } finally {
      call.busy = false;
    }
  }
}
