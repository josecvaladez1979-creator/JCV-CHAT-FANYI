import { UsageFeature } from "@prisma/client";
import { hub } from "./chat-hub";
import { CallBiller, BILLING_TICK_MS, type BillingPorts } from "./call-billing";
import { calls } from "./call-rules";
import { InsufficientFundsError, debitWallet, getWalletState, hasFreeUsage, refundUsage } from "./wallet";

// Conecta el cobro de llamadas con la cartera real y con las conexiones en tiempo real.
const ports: BillingPorts = {
  debit: async (userId, cents, feature, meta) => {
    try {
      const r = await debitWallet({
        userId,
        amountCents: cents,
        feature: UsageFeature[feature],
        metadata: meta as any,
      });
      return { ok: true, transactionId: r.transactionId, balanceCents: r.balanceCents, free: r.free };
    } catch (error) {
      if (error instanceof InsufficientFundsError) return { ok: false };
      throw error;
    }
  },
  refund: (transactionId) => refundUsage(transactionId),
  // Una cuenta de administrador siempre "alcanza": no se le cobra.
  balance: async (userId) =>
    (await hasFreeUsage(userId)) ? Number.MAX_SAFE_INTEGER : (await getWalletState(userId)).balanceCents,
  online: (userId) => hub.countForUser(userId) > 0,
  notify: (userId, payload) => {
    hub.broadcast("webrtc_signal", payload, new Set([userId]));
  },
};

export const callBiller = new CallBiller(calls, ports);

let running = false;

// Cada 5 segundos cobra el minuto que empieza y cierra las llamadas sin saldo o sin conexión.
export function startCallBilling(): () => void {
  const timer = setInterval(() => {
    if (running) return; // si un ciclo tarda, no se encima otro
    running = true;
    callBiller
      .tick()
      .catch((error) => console.error("[cobro] error en el ciclo:", error instanceof Error ? error.message : error))
      .finally(() => {
        running = false;
      });
  }, BILLING_TICK_MS);
  timer.unref();
  return () => clearInterval(timer);
}
