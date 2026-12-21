import crypto from "node:crypto";
import { RequestHandler, Router } from "express";
import rateLimit from "express-rate-limit";
import {
  MAX_CONNECTIONS_PER_USER,
  MAX_CONNECTIONS_TOTAL,
  hub,
  tickets,
} from "../chat-hub";
import {
  AUDIO_MESSAGES_ENABLED,
  isValidEmoji,
  parseChannelInput,
  parseMessageInput,
} from "../chat-rules";
import {
  createChannel,
  countRecentAudio,
  createMessage,
  emitToChannel,
  ensureMember,
  findCallablePeer,
  getAccessibleChannel,
  getAudioMessage,
  getCallCard,
  getUserName,
  joinChannelById,
  listMessages,
  listPeers,
  listVisibleChannels,
  runTranslationJob,
  serializeChannel,
  toggleReaction,
} from "../chat-service";
import { deleteMessage } from "../message-delete";
import { CALLS_ENABLED, calls, parseSignalInput } from "../call-rules";
import {
  DAILY_AUDIO_LIMIT,
  decodeAudioInput,
  keyFromStored,
  makeAudioKey,
  mimeForKey,
  storedValue,
} from "../audio-rules";
import { deleteAudio, getAudio, isAudioStorageConfigured, putAudio } from "../audio-storage";
import { runVoiceTranslationJob } from "../voice-translation";
import { callBiller } from "../call-billing-runtime";
import { formatMXN } from "../call-billing";
import { getIceServers } from "../ice-servers";
import { asyncHandler } from "../http";
import { requireAuth } from "../security";

// El chat es gratis: estos límites solo frenan abusos, por usuario.
export const chatRouter = Router();

let lastPushError: string | null = null;

function perUser(windowMs: number, limit: number, error: string) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    keyGenerator: (req) => req.user?.id ?? req.ip ?? "unknown",
    message: { error },
  });
}

const readLimiter = perUser(60_000, 120, "Demasiadas consultas. Espera un momento.");
const messageLimiter = perUser(10_000, 15, "Estás enviando mensajes muy rápido. Espera unos segundos.");
const typingLimiter = perUser(60_000, 90, "Demasiados avisos de escritura.");
const channelLimiter = perUser(60 * 60_000, 10, "Has creado demasiados canales. Inténtalo más tarde.");
const audioLimiter = perUser(60_000, 10, "Estás enviando muchas notas de voz. Espera un momento.");
// Solo cuenta contra este límite quien manda notas de voz; los mensajes de texto no se ven afectados.
const audioLimiterIfAudio: RequestHandler = (req, res, next) =>
  req.body?.isAudio === true ? audioLimiter(req, res, next) : next();
const signalLimiter = perUser(60_000, 600, "Demasiadas señales de llamada. Espera un momento.");
const iceLimiter = perUser(60_000, 20, "Demasiadas llamadas seguidas. Espera un momento.");
const ticketLimiter = perUser(60_000, 30, "Demasiadas conexiones. Espera un momento.");

// -------------------- Tiempo real (SSE) --------------------
// Se autentica con un boleto de un solo uso porque EventSource no admite cabeceras.

chatRouter.get("/stream", (req, res) => {
  const ticket = typeof req.query.ticket === "string" ? req.query.ticket : "";
  const userId = tickets.consume(ticket);

  if (!userId) {
    res.status(401).json({ error: "Boleto inválido o vencido." });
    return;
  }

  if (
    hub.count() >= MAX_CONNECTIONS_TOTAL ||
    hub.countForUser(userId) >= MAX_CONNECTIONS_PER_USER
  ) {
    res.status(503).json({ error: "Demasiadas conexiones abiertas." });
    return;
  }

  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  // Sin retraso ni cierre por inactividad del socket: es una conexión larga.
  req.socket?.setNoDelay?.(true);
  req.socket?.setKeepAlive?.(true);
  res.flushHeaders?.();
  res.write("retry: 3000\n\n");

  const conn = hub.add(userId, res);
  hub.sendTo(conn, "connected", { userId });
  console.log(`[sse] conexión abierta (usuario ${userId.slice(0, 6)}…, conexiones: ${hub.count()})`);

  req.on("close", () => {
    hub.remove(conn.id);
    console.log(`[sse] conexión cerrada (usuario ${userId.slice(0, 6)}…, conexiones: ${hub.count()})`);
  });
});

// -------------------- Todo lo demás exige sesión --------------------

chatRouter.use(requireAuth);

chatRouter.post("/stream-ticket", ticketLimiter, (req, res) => {
  res.status(200).json({ ticket: tickets.issue(req.user!.id), expiresIn: 30 });
});

chatRouter.get(
  "/channels",
  readLimiter,
  asyncHandler(async (req, res) => {
    const channels = await listVisibleChannels(req.user!.id);
    res.status(200).json({ channels: channels.map(serializeChannel) });
  })
);

chatRouter.post(
  "/channels",
  channelLimiter,
  asyncHandler(async (req, res) => {
    const parsed = parseChannelInput(req.body);
    if (parsed.ok === false) {
      res.status(400).json({ error: parsed.error });
      return;
    }

    const result = await createChannel(req.user!.id, parsed.value);
    if (result.ok === false) {
      res.status(result.error === "exists" ? 409 : 429).json({
        error:
          result.error === "exists"
            ? "Ya existe un canal con ese nombre."
            : "Llegaste al máximo de canales que puedes crear.",
      });
      return;
    }

    const channel = serializeChannel(result.channel);

    // Un canal privado solo se anuncia a su creador.
    if (result.channel.isPrivate) {
      hub.broadcast("channel_created", channel, new Set([req.user!.id]));
    } else {
      hub.broadcast("channel_created", channel, null);
    }

    res.status(201).json({ channel });
  })
);

chatRouter.post(
  "/channels/:id/join",
  readLimiter,
  asyncHandler(async (req, res) => {
    const channel = await joinChannelById(req.user!.id, req.params.id);
    if (!channel) {
      res.status(404).json({ error: "Canal no encontrado." });
      return;
    }
    res.status(200).json({ channel: serializeChannel(channel) });
  })
);

chatRouter.get(
  "/messages",
  readLimiter,
  asyncHandler(async (req, res) => {
    const channel = await getAccessibleChannel(req.query.channelId, req.user!.id);
    if (!channel) {
      res.status(404).json({ error: "Canal no encontrado." });
      return;
    }

    let before: Date | undefined;
    if (typeof req.query.before === "string") {
      before = new Date(req.query.before);
      if (Number.isNaN(before.getTime())) {
        res.status(400).json({ error: "La fecha no es válida." });
        return;
      }
    }

    const limit = typeof req.query.limit === "string" ? Number(req.query.limit) : 100;

    // Quien abre un canal pasa a ser miembro (así recibe sus traducciones).
    await ensureMember(channel.id, req.user!.id);

    // Hora del servidor ANTES de consultar: el cliente la usa para distinguir
    // un mensaje borrado de uno que aún no aparece en la lista.
    const serverTime = Date.now();
    const messages = await listMessages(channel.id, {
      before,
      limit: Number.isFinite(limit) ? limit : 100,
    });
    res.status(200).json({ messages, serverTime });
  })
);

chatRouter.post(
  "/messages",
  messageLimiter,
  audioLimiterIfAudio,
  asyncHandler(async (req, res) => {
    const channel = await getAccessibleChannel(req.body?.channelId, req.user!.id);
    if (!channel) {
      res.status(404).json({ error: "Canal no encontrado." });
      return;
    }

    if (req.body?.isAudio === true && !AUDIO_MESSAGES_ENABLED) {
      res.status(400).json({ error: "Las notas de voz estarán disponibles pronto." });
      return;
    }

    // Se ignoran senderId, senderName, etc. del cuerpo: manda la sesión.
    const parsed = parseMessageInput(req.body, channel.isE2EE);
    if (parsed.ok === false) {
      res.status(400).json({ error: parsed.error });
      return;
    }

    let input = parsed.value;
    let uploadedKey: string | null = null;

    // Nota de voz: el archivo se guarda en R2 (privado) y en la base solo queda su clave.
    // Los audios NUNCA se guardan dentro de la base de datos.
    if (input.isAudio) {
      if (!isAudioStorageConfigured()) {
        res.status(503).json({ error: "Las notas de voz no están disponibles por ahora." });
        return;
      }

      const decoded = decodeAudioInput(input.audioBase64);
      if (decoded.ok === false) {
        res.status(400).json({ error: decoded.error });
        return;
      }

      const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
      if ((await countRecentAudio(req.user!.id, since)) >= DAILY_AUDIO_LIMIT) {
        res.status(429).json({ error: "Llegaste al límite de notas de voz de hoy. Inténtalo mañana." });
        return;
      }

      const key = makeAudioKey(crypto.randomUUID(), decoded.kind);
      try {
        await putAudio(key, decoded.bytes, decoded.kind.mime);
      } catch (error) {
        console.error("[audio] no se pudo guardar en R2:", error instanceof Error ? error.message : error);
        res.status(502).json({ error: "No se pudo guardar la nota de voz. Inténtalo de nuevo." });
        return;
      }
      uploadedKey = key;
      input = { ...input, audioBase64: storedValue(key) };
    }

    let created;
    try {
      created = await createMessage(req.user!.id, channel, input);
    } catch (error) {
      // Si el mensaje no se pudo guardar, el archivo no se queda huérfano en la nube.
      if (uploadedKey) await deleteAudio(uploadedKey).catch(() => {});
      throw error;
    }
    const { id, message } = created;

    const delivered = await emitToChannel(channel, "new_message", message);
    console.log(`[chat] mensaje entregado en vivo a ${delivered} conexión(es)`);

    // Aviso del sistema para quienes tengan la aplicación cerrada. No se espera y un fallo aquí
    // nunca impide el envío del mensaje.
    import("../push-service")
      .then(({ pushService }) =>
        pushService.notifyNewMessage({
          channelId: channel.id,
          senderId: req.user!.id,
          senderName: message.senderName,
          text: message.text,
          isE2EE: message.isE2EE,
          isAudio: parsed.value.isAudio,
        })
      )
      .catch((error) => {
        const detail = error instanceof Error ? error.message : String(error);
        if (detail !== lastPushError) {
          lastPushError = detail; // se avisa una vez por tipo de error, no en cada mensaje
          console.error("[push] no disponible:", detail);
        }
      });

    // La traducción corre aparte: el mensaje ya se entregó.
    if (!parsed.value.isE2EE) {
      const job = parsed.value.isAudio ? runVoiceTranslationJob(id) : runTranslationJob(id);
      job.catch((error) =>
        console.error("[chat] Error en la traducción:", error instanceof Error ? error.message : error)
      );
    }

    res.status(201).json({ message });
  })
);

chatRouter.post(
  "/messages/:id/reactions",
  messageLimiter,
  asyncHandler(async (req, res) => {
    if (!isValidEmoji(req.body?.emoji)) {
      res.status(400).json({ error: "Emoji no válido." });
      return;
    }

    const result = await toggleReaction(req.user!.id, req.params.id, req.body.emoji);
    if (!result) {
      res.status(404).json({ error: "Mensaje no encontrado." });
      return;
    }

    await emitToChannel(result.channel, "message_reaction", {
      messageId: req.params.id,
      reactions: result.reactions,
    });

    res.status(200).json({ reactions: result.reactions });
  })
);

chatRouter.post(
  "/typing",
  typingLimiter,
  asyncHandler(async (req, res) => {
    const channel = await getAccessibleChannel(req.body?.channelId, req.user!.id);
    if (!channel) {
      res.status(404).json({ error: "Canal no encontrado." });
      return;
    }

    const userName = await getUserName(req.user!.id);
    if (userName) {
      await emitToChannel(channel, "typing", {
        channelId: channel.id,
        userId: req.user!.id,
        userName,
        isTyping: req.body?.isTyping === true,
      });
    }

    res.status(204).end();
  })
);

// -------------------- Llamadas y videollamadas --------------------
// El servidor solo reenvía las señales entre las dos personas (nada de audio ni
// video pasa por aquí) y no guarda nada: las llamadas viven en memoria.

chatRouter.get(
  "/ice-servers",
  iceLimiter,
  asyncHandler(async (_req, res) => {
    if (!CALLS_ENABLED) {
      res.status(503).json({ error: "Las llamadas no están disponibles por ahora." });
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json(await getIceServers());
  })
);

// Un fallo en los avisos del sistema nunca debe impedir una llamada.
async function notifyCall(
  input: Parameters<(typeof import("../push-service"))["pushService"]["notifyCall"]>[0]
): Promise<{ sent: number }> {
  try {
    const { pushService } = await import("../push-service");
    return await pushService.notifyCall(input);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    if (detail !== lastPushError) {
      lastPushError = detail;
      console.error("[push] no disponible:", detail);
    }
    return { sent: 0 };
  }
}

const CALL_ERRORS = {
  self: [400, "No puedes llamarte a ti mismo."],
  caller_busy: [409, "Ya estás en otra llamada."],
  callee_busy: [409, "La otra persona está en otra llamada."],
  too_many: [429, "Estás llamando demasiado seguido. Espera un minuto."],
} as const;

chatRouter.post(
  "/webrtc/signal",
  signalLimiter,
  asyncHandler(async (req, res) => {
    if (!CALLS_ENABLED) {
      res.status(503).json({ error: "Las llamadas no están disponibles por ahora." });
      return;
    }

    const parsed = parseSignalInput(req.body);
    if (parsed.ok === false) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    const input = parsed.value;
    const me = req.user!.id;

    if (input.signalType === "call_request") {
      const targetId = input.targetUserId!;
      if (targetId === me) {
        res.status(400).json({ error: CALL_ERRORS.self[1] });
        return;
      }

      const peer = await findCallablePeer(me, targetId);
      if (!peer) {
        res.status(404).json({ error: "No encontramos a esa persona." });
        return;
      }
      // Paga quien llama: debe tener saldo para al menos el primer minuto (antes de hacer sonar a nadie).
      const pre = await callBiller.canStart(me, input.callType!);
      if (pre.ok === false) {
        const rate = formatMXN(pre.rateCentsPerMin);
        res.status(402).json({
          error: `Necesitas al menos ${rate} de saldo para llamar (tarifa: ${rate} por minuto iniciado). Recarga desde el botón de la tarjeta.`,
          rateCentsPerMin: pre.rateCentsPerMin,
        });
        return;
      }

      const created = calls.create(me, targetId, input.callType!);
      if (created.ok === false) {
        const [status, error] = CALL_ERRORS[created.error];
        res.status(status).json({ error });
        return;
      }

      // Nombre y foto salen de la cuenta, nunca de lo que mande el navegador.
      const card = await getCallCard(me);
      const callerName = card?.name ?? "Alguien";

      const delivered = hub.broadcast(
        "webrtc_signal",
        {
          signalType: "call_request",
          callId: created.call.id,
          callType: created.call.type,
          senderId: me,
          senderName: callerName,
          senderAvatar: card?.avatar ?? "",
        },
        new Set([targetId])
      );

      // Aviso del sistema por si tiene la aplicación cerrada o en segundo plano. Si la app está a la
      // vista, el aviso no se muestra (ya suena dentro de ella).
      const pushed = await notifyCall({
        kind: "call",
        calleeId: targetId,
        callId: created.call.id,
        callerName,
        callType: created.call.type,
      });

      // Ni conectada ni con avisos activados: no hay forma de avisarle.
      if (delivered === 0 && pushed.sent === 0) {
        calls.discard(created.call.id);
        res.status(409).json({
          error: `${peer.name} no está conectado en este momento y no tiene avisos activados.`,
        });
        return;
      }

      res.status(201).json({ callId: created.call.id, rateCentsPerMin: pre.rateCentsPerMin });
      return;
    }

    const auth = calls.authorize(input.callId!, me, input.signalType);
    if (auth.ok === false) {
      const status = auth.error === "not_found" ? 404 : auth.error === "forbidden" ? 403 : 409;
      res.status(status).json({ error: "La llamada ya terminó o no existe." });
      return;
    }

    // Al contestar se cobra el primer minuto a quien llamó. Si no se puede, la llamada no empieza.
    if (input.signalType === "call_accepted") {
      const billed = await callBiller.onAccepted(auth.call);
      if (billed.ok === false) {
        calls.discard(auth.call.id);
        hub.broadcast(
          "webrtc_signal",
          { signalType: "call_ended", callId: auth.call.id, senderId: "system", reason: billed.reason },
          new Set([auth.call.callerId])
        );
        res.status(409).json({ error: "La llamada no pudo iniciar." });
        return;
      }
    }

    // Si colgaron a los pocos segundos, se devuelve el primer minuto.
    if (input.signalType === "call_ended") {
      callBiller.settle(auth.call).catch(() => {});
    }

    // Quien llamó colgó antes de que contestaran: el aviso de llamada se reemplaza por "Llamada perdida".
    if (input.signalType === "call_ended" && auth.call.state === "ringing" && auth.call.callerId === me) {
      getCallCard(me)
        .then((card) =>
          notifyCall({
            kind: "missed_call",
            calleeId: auth.to,
            callId: auth.call.id,
            callerName: card?.name ?? "Alguien",
            callType: auth.call.type,
          })
        )
        .catch(() => {});
    }

    hub.broadcast(
      "webrtc_signal",
      {
        signalType: input.signalType,
        callId: auth.call.id,
        callType: auth.call.type,
        senderId: me,
        ...(input.sdp ? { sdp: input.sdp } : {}),
        ...(input.candidate ? { candidate: input.candidate } : {}),
      },
      new Set([auth.to])
    );
    res.status(204).end();
  })
);

// -------------------- Notas de voz: reproducir --------------------
// El bucket es privado: el audio solo sale por aquí, y solo para quien tiene acceso al canal.

chatRouter.get(
  "/audio/:id",
  readLimiter,
  asyncHandler(async (req, res) => {
    const row = await getAudioMessage(req.params.id);
    const key = row ? keyFromStored(row.audioBase64) : null;
    const channel = row ? await getAccessibleChannel(row.channelId, req.user!.id) : null;
    if (!row || !key || !channel) {
      res.status(404).json({ error: "Audio no encontrado." });
      return;
    }

    let bytes: Buffer | null;
    try {
      bytes = await getAudio(key);
    } catch (error) {
      console.error("[audio] no se pudo leer de R2:", error instanceof Error ? error.message : error);
      res.status(502).json({ error: "No se pudo cargar la nota de voz. Inténtalo de nuevo." });
      return;
    }
    if (!bytes) {
      res.status(404).json({ error: "Esta nota de voz ya no está disponible." });
      return;
    }

    res.status(200);
    res.setHeader("Content-Type", mimeForKey(key));
    res.setHeader("Content-Length", String(bytes.length));
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.end(bytes);
  })
);

// -------------------- Llamada que está sonando --------------------
// Para quien toca el aviso con la app cerrada: al abrirla pregunta si hay una llamada esperando.

chatRouter.get(
  "/calls/pending",
  readLimiter,
  asyncHandler(async (req, res) => {
    const call = CALLS_ENABLED ? calls.pendingFor(req.user!.id) : null;
    if (!call) {
      res.status(200).json({ call: null });
      return;
    }

    const card = await getCallCard(call.callerId);
    res.status(200).json({
      call: {
        callId: call.id,
        callType: call.type,
        senderId: call.callerId,
        senderName: card?.name ?? "Alguien",
        senderAvatar: card?.avatar ?? "",
      },
    });
  })
);

chatRouter.get(
  "/users",
  readLimiter,
  asyncHandler(async (req, res) => {
    res.status(200).json({ users: await listPeers(req.user!.id) });
  })
);

chatRouter.delete(
  "/messages/:id",
  messageLimiter,
  asyncHandler(async (req, res) => {
    const result = await deleteMessage(req.user!.id, req.params.id);

    if (result.ok === false) {
      res.status(result.error === "forbidden" ? 403 : 404).json({
        error:
          result.error === "forbidden"
            ? "Solo puedes borrar tus propios mensajes."
            : "Mensaje no encontrado.",
      });
      return;
    }

    // Desaparece en vivo para todos los que están en el canal.
    if (result.channel) {
      await emitToChannel(result.channel, "message_deleted", {
        messageId: req.params.id,
        channelId: result.channelId,
      });
    }
    res.status(204).end();
  })
);
