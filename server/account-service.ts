import bcrypt from "bcryptjs";
import { Role } from "@prisma/client";
import { prisma } from "./db";
import { hub } from "./chat-hub";
import { DEFAULT_CHANNEL_NAME } from "./chat-service";
import { collectAudioKeys, decideChannelFate } from "./account-rules";
import { deleteAudio, isAudioStorageConfigured } from "./audio-storage";
import { markUserDeleted } from "./security";

// ========================================================
// ELIMINAR CUENTA
// Se borra todo lo que identifica a la persona: la cuenta (con su foto), sus mensajes y reacciones,
// sus notas de voz (también en R2), sus canales sin otros miembros, sus sesiones y sus avisos.
// Lo que la ley obliga a guardar NO se borra, pero queda sin vínculo con la cuenta:
//  · el libro de movimientos del saldo (la cartera se desvincula de la persona),
//  · los registros fiscales de ventas (por diseño no dependen de ningún usuario).
// ========================================================

// Solo las operaciones que se usan, para poder probar el borrado con una base de datos de mentira.
export interface DeletionTx {
  message: {
    findMany(args: any): Promise<{ id: string; audioBase64: string | null }[]>;
    deleteMany(args: any): Promise<{ count: number }>;
  };
  channel: {
    findMany(args: any): Promise<{ id: string; name: string; members: { userId: string }[] }[]>;
    delete(args: any): Promise<unknown>;
    update(args: any): Promise<unknown>;
  };
  wallet: { updateMany(args: any): Promise<{ count: number }> };
  user: { delete(args: any): Promise<unknown> };
}

export async function runDeletion(tx: DeletionTx, userId: string, defaultChannelName: string) {
  const messageIds = new Set<string>();
  const audioRows: { audioBase64: string | null }[] = [];

  // 1) Sus mensajes (las reacciones y los permisos se borran solos con la cuenta).
  const own = await tx.message.findMany({
    where: { senderId: userId },
    select: { id: true, audioBase64: true },
  });
  for (const m of own) {
    messageIds.add(m.id);
    audioRows.push(m);
  }

  // 2) Canales que creó: se borran si nadie más los usa; si no, siguen sin dueño.
  const channels = await tx.channel.findMany({
    where: { createdById: userId },
    select: { id: true, name: true, members: { select: { userId: true } } },
  });
  for (const channel of channels) {
    const fate = decideChannelFate(
      { name: channel.name, memberIds: channel.members.map((m) => m.userId) },
      userId,
      defaultChannelName
    );

    if (fate === "delete") {
      const inside = await tx.message.findMany({
        where: { channelId: channel.id },
        select: { id: true, audioBase64: true },
      });
      for (const m of inside) {
        messageIds.add(m.id);
        audioRows.push(m);
      }
      await tx.message.deleteMany({ where: { channelId: channel.id } });
      await tx.channel.delete({ where: { id: channel.id } });
    } else {
      await tx.channel.update({ where: { id: channel.id }, data: { createdById: null } });
    }
  }

  // 3) La cartera y su libro de movimientos se conservan, sin vínculo con la persona.
  await tx.wallet.updateMany({ where: { userId }, data: { userId: null } });

  // 4) Por último, la cuenta. De aquí se borran en cascada mensajes, reacciones, miembros, sesiones,
  //    enlaces de recuperación y avisos push.
  await tx.user.delete({ where: { id: userId } });

  return { messageIds: [...messageIds], audioKeys: collectAudioKeys(audioRows) };
}

export type DeleteAccountResult =
  | { ok: true; name: string; email: string; deletedMessages: number }
  | { ok: false; error: "not_found" | "bad_password" | "in_org" | "last_admin" };

export async function deleteAccount(userId: string, password: string): Promise<DeleteAccountResult> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, name: true, email: true, passwordHash: true, role: true, orgId: true },
  });
  if (!user) return { ok: false, error: "not_found" };

  if (!(await bcrypt.compare(password.slice(0, 1024), user.passwordHash))) {
    return { ok: false, error: "bad_password" };
  }

  // Una cuenta de empresa tiene suscripción y facturas: la elimina soporte.
  if (user.orgId) return { ok: false, error: "in_org" };

  // Sin administradores nadie podría atender la plataforma.
  if (user.role === Role.ADMIN) {
    const others = await prisma.user.count({ where: { role: Role.ADMIN, id: { not: userId } } });
    if (others === 0) return { ok: false, error: "last_admin" };
  }

  const done = await prisma.$transaction(
    (tx) => runDeletion(tx as unknown as DeletionTx, userId, DEFAULT_CHANNEL_NAME),
    { timeout: 30_000 }
  );

  // A partir de aquí la cuenta ya no existe: su sesión actual deja de servir de inmediato.
  markUserDeleted(userId);

  // Notas de voz en R2. Si algo falla, el barrido automático las borra a los 4 días.
  if (isAudioStorageConfigured()) {
    await Promise.allSettled(done.audioKeys.map((key) => deleteAudio(key)));
  }

  // Quien tenga el chat abierto ve desaparecer esos mensajes.
  for (const id of done.messageIds.slice(0, 1000)) {
    hub.broadcast("message_deleted", { messageId: id }, null);
  }

  return { ok: true, name: user.name, email: user.email, deletedMessages: done.messageIds.length };
}
