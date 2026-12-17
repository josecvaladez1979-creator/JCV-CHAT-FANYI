import { AUDIO_RETENTION_DAYS, audioCutoff, keyFromStored } from "./audio-rules";
import { deleteAudio, isAudioStorageConfigured, sweepExpiredObjects } from "./audio-storage";

// ========================================================
// Las notas de voz se borran SOLAS a los 4 días: el archivo en R2 y el mensaje.
// Corre aunque MESSAGE_RETENTION_DAYS esté vacío. Además conviene poner en Cloudflare una
// regla de ciclo de vida de 4 días en el bucket: es un segundo seguro que no depende del servidor.
// ========================================================

const BATCH = 200;
const MAX_BATCHES = 25;

// Las piezas externas se pasan como parámetro para poder probar el borrado sin base de datos.
export interface AudioPurgeDeps {
  storageOn: boolean;
  findExpired(cutoff: Date, take: number): Promise<{ id: string; audioBase64: string | null }[]>;
  deleteRows(ids: string[]): Promise<number>;
  deleteObject(key: string): Promise<void>;
  sweepObjects(cutoff: Date): Promise<number>;
  announce(messageId: string): void;
}

// La base de datos y el tiempo real se cargan solo al usarse (así este archivo se puede probar solo).
async function realDeps(): Promise<AudioPurgeDeps> {
  const { prisma } = await import("./db");
  const { hub } = await import("./chat-hub");
  return {
    storageOn: isAudioStorageConfigured(),
    findExpired: (cutoff, take) =>
      prisma.message.findMany({
        where: { isAudio: true, createdAt: { lt: cutoff } },
        select: { id: true, audioBase64: true },
        take,
      }),
    deleteRows: async (ids) => (await prisma.message.deleteMany({ where: { id: { in: ids } } })).count,
    deleteObject: deleteAudio,
    sweepObjects: (cutoff) => sweepExpiredObjects(cutoff),
    // Para quien tenga el chat abierto, el audio desaparece de la pantalla.
    announce: (messageId) => {
      hub.broadcast("message_deleted", { messageId }, null);
    },
  };
}

export async function purgeExpiredAudio(
  options: { now?: Date; deps?: AudioPurgeDeps } = {},
): Promise<{ messages: number; orphanObjects: number }> {
  const deps = options.deps ?? (await realDeps());
  const cutoff = audioCutoff(options.now ?? new Date());
  let messages = 0;

  for (let i = 0; i < MAX_BATCHES; i++) {
    const rows = await deps.findExpired(cutoff, BATCH);
    if (rows.length === 0) break;

    if (deps.storageOn) {
      for (const row of rows) {
        const key = keyFromStored(row.audioBase64);
        if (key) await deps.deleteObject(key).catch(() => {}); // si falla, lo recoge el barrido de abajo
      }
    }

    messages += await deps.deleteRows(rows.map((r) => r.id));
    for (const row of rows) deps.announce(row.id);

    if (rows.length < BATCH) break;
  }

  // Archivos huérfanos o que no se pudieron borrar arriba (aunque su mensaje ya no exista).
  const orphanObjects = deps.storageOn ? await deps.sweepObjects(cutoff).catch(() => 0) : 0;

  return { messages, orphanObjects };
}

// Primera vuelta 90 segundos después de arrancar y luego cada hora.
export function startAudioRetentionJob(): () => void {
  console.log(`[audios] los audios se borran solos a los ${AUDIO_RETENTION_DAYS} días`);

  const run = () => {
    purgeExpiredAudio()
      .then((r) => {
        if (r.messages > 0 || r.orphanObjects > 0) {
          console.log(`[audios] borrados: ${r.messages} mensaje(s) y ${r.orphanObjects} archivo(s) sueltos`);
        }
      })
      .catch((error) =>
        console.error("[audios] error al borrar audios vencidos:", error instanceof Error ? error.message : error),
      );
  };

  const first = setTimeout(run, 90_000);
  const timer = setInterval(run, 60 * 60_000);
  first.unref();
  timer.unref();
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}
