import crypto from "node:crypto";

// ========================================================
// REGLAS PURAS DE LAS LLAMADAS (sin base de datos ni red)
// Las llamadas van de persona a persona (WebRTC). El servidor SOLO pasa las
// señales para que los dos teléfonos se encuentren: no recibe ni guarda audio,
// video ni historial. Todo vive en memoria y desaparece al colgar.
// ========================================================

// Interruptor general. En false, el servidor rechaza toda señal de llamada.
export const CALLS_ENABLED = true;

export const CALL_TYPES = ["voice", "video"] as const;
export type CallType = (typeof CALL_TYPES)[number];

export const SIGNAL_TYPES = [
  "call_request",
  "call_accepted",
  "call_declined",
  "call_ended",
  "offer",
  "answer",
  "ice_candidate",
] as const;
export type SignalType = (typeof SIGNAL_TYPES)[number];

export const MAX_SDP_CHARS = 20_000;
export const MAX_CANDIDATE_CHARS = 1_500;
export const RING_TTL_MS = 60_000; // sonando sin contestar
export const MAX_CALL_MS = 3 * 60 * 60 * 1000; // una llamada nunca dura más de 3 horas
export const MAX_REQUESTS_PER_MINUTE = 6; // llamadas nuevas por persona

export type SignalInput = {
  signalType: SignalType;
  callType?: CallType;
  targetUserId?: string;
  callId?: string;
  sdp?: { type: "offer" | "answer"; sdp: string };
  candidate?: {
    candidate: string;
    sdpMid?: string | null;
    sdpMLineIndex?: number | null;
    usernameFragment?: string | null;
  };
};

export type ParsedSignal = { ok: true; value: SignalInput } | { ok: false; error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Solo se aceptan y reenvían estos campos: nada de datos libres del navegador.
export function parseSignalInput(body: unknown): ParsedSignal {
  if (!isRecord(body)) return { ok: false, error: "Señal de llamada inválida." };

  const signalType = body.signalType;
  if (typeof signalType !== "string" || !(SIGNAL_TYPES as readonly string[]).includes(signalType)) {
    return { ok: false, error: "Tipo de señal no permitido." };
  }
  const type = signalType as SignalType;

  if (type === "call_request") {
    const target = body.targetUserId;
    if (typeof target !== "string" || target.length === 0 || target.length > 100) {
      return { ok: false, error: "Elige a quién llamar." };
    }
    if (typeof body.callType !== "string" || !(CALL_TYPES as readonly string[]).includes(body.callType)) {
      return { ok: false, error: "Tipo de llamada inválido." };
    }
    return { ok: true, value: { signalType: type, targetUserId: target, callType: body.callType as CallType } };
  }

  const callId = body.callId;
  if (typeof callId !== "string" || callId.length < 8 || callId.length > 64) {
    return { ok: false, error: "Falta el identificador de la llamada." };
  }

  if (type === "offer" || type === "answer") {
    const sdp = body.sdp;
    if (
      !isRecord(sdp) ||
      sdp.type !== type ||
      typeof sdp.sdp !== "string" ||
      sdp.sdp.length === 0 ||
      sdp.sdp.length > MAX_SDP_CHARS
    ) {
      return { ok: false, error: "Datos de conexión inválidos." };
    }
    return { ok: true, value: { signalType: type, callId, sdp: { type, sdp: sdp.sdp } } };
  }

  if (type === "ice_candidate") {
    const c = body.candidate;
    if (!isRecord(c) || typeof c.candidate !== "string" || c.candidate.length === 0 || c.candidate.length > MAX_CANDIDATE_CHARS) {
      return { ok: false, error: "Candidato de conexión inválido." };
    }
    const candidate: NonNullable<SignalInput["candidate"]> = { candidate: c.candidate };
    if (typeof c.sdpMid === "string" && c.sdpMid.length <= 64) candidate.sdpMid = c.sdpMid;
    if (typeof c.sdpMLineIndex === "number" && Number.isInteger(c.sdpMLineIndex) && c.sdpMLineIndex >= 0 && c.sdpMLineIndex < 16) {
      candidate.sdpMLineIndex = c.sdpMLineIndex;
    }
    if (typeof c.usernameFragment === "string" && c.usernameFragment.length <= 64) {
      candidate.usernameFragment = c.usernameFragment;
    }
    return { ok: true, value: { signalType: type, callId, candidate } };
  }

  return { ok: true, value: { signalType: type, callId } };
}

// -------------------- Llamadas en curso (solo memoria) --------------------

export type CallState = "ringing" | "accepted";

export type CallRecord = {
  id: string;
  callerId: string;
  calleeId: string;
  type: CallType;
  state: CallState;
  createdAt: number;
  // Cobro por minuto (lo maneja call-billing.ts; paga quien llama).
  acceptedAt: number | null;
  billedMinutes: number;
  firstChargeTxId: string | null;
  busy: boolean; // hay un cobro en curso: evita cobrar dos veces el mismo minuto
  offlineSince: number | null;
};

export type CreateResult =
  | { ok: true; call: CallRecord }
  | { ok: false; error: "self" | "caller_busy" | "callee_busy" | "too_many" };

export type AuthorizeResult =
  | { ok: true; call: CallRecord; to: string }
  | { ok: false; error: "not_found" | "forbidden" | "bad_state" };

export class CallRegistry {
  private calls = new Map<string, CallRecord>();
  private byUser = new Map<string, string>();
  private requests = new Map<string, number[]>();

  constructor(private now: () => number = Date.now) {}

  private expired(call: CallRecord, t: number): boolean {
    const age = t - call.createdAt;
    // Una llamada contestada la cierra el cobro (y avisa a los dos) en MAX_CALL_MS; esto es solo el respaldo.
    return call.state === "ringing" ? age > RING_TTL_MS : age > MAX_CALL_MS + 60_000;
  }

  private drop(call: CallRecord): void {
    this.calls.delete(call.id);
    if (this.byUser.get(call.callerId) === call.id) this.byUser.delete(call.callerId);
    if (this.byUser.get(call.calleeId) === call.id) this.byUser.delete(call.calleeId);
  }

  // Limpia lo vencido. Se llama al crear y al consultar: no hacen falta temporizadores.
  sweep(): void {
    const t = this.now();
    for (const call of [...this.calls.values()]) {
      if (this.expired(call, t)) this.drop(call);
    }
    for (const [userId, stamps] of [...this.requests.entries()]) {
      const recent = stamps.filter((s) => t - s < 60_000);
      if (recent.length === 0) this.requests.delete(userId);
      else this.requests.set(userId, recent);
    }
  }

  size(): number {
    return this.calls.size;
  }

  get(callId: string): CallRecord | undefined {
    return this.calls.get(callId);
  }

  // Llamadas contestadas y en curso (el cobro las revisa cada pocos segundos).
  accepted(): CallRecord[] {
    return [...this.calls.values()].filter((c) => c.state === "accepted" && c.acceptedAt !== null);
  }

  // La llamada que está sonando para esta persona (si abre la app después de recibir el aviso).
  pendingFor(userId: string): CallRecord | null {
    this.sweep();
    for (const call of this.calls.values()) {
      if (call.calleeId === userId && call.state === "ringing") return call;
    }
    return null;
  }

  // Cancela una llamada que no se pudo avisar a nadie.
  discard(callId: string): void {
    const call = this.calls.get(callId);
    if (call) this.drop(call);
  }

  isBusy(userId: string): boolean {
    this.sweep();
    return this.byUser.has(userId);
  }

  create(callerId: string, calleeId: string, type: CallType): CreateResult {
    this.sweep();
    if (callerId === calleeId) return { ok: false, error: "self" };
    if (this.byUser.has(callerId)) return { ok: false, error: "caller_busy" };
    if (this.byUser.has(calleeId)) return { ok: false, error: "callee_busy" };

    const t = this.now();
    const recent = this.requests.get(callerId) ?? [];
    if (recent.length >= MAX_REQUESTS_PER_MINUTE) return { ok: false, error: "too_many" };
    this.requests.set(callerId, [...recent, t]);

    const call: CallRecord = {
      id: crypto.randomUUID(),
      callerId,
      calleeId,
      type,
      state: "ringing",
      createdAt: t,
      acceptedAt: null,
      billedMinutes: 0,
      firstChargeTxId: null,
      busy: false,
      offlineSince: null,
    };
    this.calls.set(call.id, call);
    this.byUser.set(callerId, call.id);
    this.byUser.set(calleeId, call.id);
    return { ok: true, call };
  }

  // Decide si `senderId` puede mandar esta señal y a quién se le reenvía.
  // Aplica los cambios de estado (contestar, rechazar, colgar).
  authorize(callId: string, senderId: string, signalType: SignalType): AuthorizeResult {
    const call = this.calls.get(callId);
    if (!call) return { ok: false, error: "not_found" };
    if (this.expired(call, this.now())) {
      this.drop(call);
      return { ok: false, error: "not_found" };
    }

    const isCaller = call.callerId === senderId;
    const isCallee = call.calleeId === senderId;
    if (!isCaller && !isCallee) return { ok: false, error: "forbidden" };
    const to = isCaller ? call.calleeId : call.callerId;

    switch (signalType) {
      case "call_accepted":
        if (!isCallee) return { ok: false, error: "forbidden" };
        if (call.state !== "ringing") return { ok: false, error: "bad_state" };
        call.state = "accepted";
        call.acceptedAt = this.now();
        return { ok: true, call, to };

      case "call_declined":
        if (!isCallee) return { ok: false, error: "forbidden" };
        if (call.state !== "ringing") return { ok: false, error: "bad_state" };
        this.drop(call);
        return { ok: true, call, to };

      case "call_ended":
        this.drop(call);
        return { ok: true, call, to };

      case "offer":
        if (!isCaller) return { ok: false, error: "forbidden" };
        if (call.state !== "accepted") return { ok: false, error: "bad_state" };
        return { ok: true, call, to };

      case "answer":
        if (!isCallee) return { ok: false, error: "forbidden" };
        if (call.state !== "accepted") return { ok: false, error: "bad_state" };
        return { ok: true, call, to };

      case "ice_candidate":
        if (call.state !== "accepted") return { ok: false, error: "bad_state" };
        return { ok: true, call, to };

      default:
        return { ok: false, error: "forbidden" };
    }
  }
}

export const calls = new CallRegistry();
