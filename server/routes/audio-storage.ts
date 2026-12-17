import { AUDIO_KEY_PREFIX } from "./audio-rules";

// ========================================================
// CLOUDFLARE R2 — almacenamiento privado de las notas de voz
// Nada es público: los audios solo salen por el servidor, después de comprobar que
// la persona tiene acceso al canal. Si el paquete o las variables faltan, el servidor
// arranca igual y solo quedan apagadas las notas de voz.
// Variables (Render): R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET
// ========================================================

type Env = Record<string, string | undefined>;

export function r2Config(env: Env = process.env) {
  const accountId = env.R2_ACCOUNT_ID?.trim();
  const accessKeyId = env.R2_ACCESS_KEY_ID?.trim();
  const secretAccessKey = env.R2_SECRET_ACCESS_KEY?.trim();
  const bucket = env.R2_BUCKET?.trim();
  if (!accountId || !accessKeyId || !secretAccessKey || !bucket) return null;

  // R2_ENDPOINT solo se usa para pruebas o para una dirección propia.
  const custom = env.R2_ENDPOINT?.trim();
  return {
    bucket,
    accessKeyId,
    secretAccessKey,
    endpoint: custom || `https://${accountId}.r2.cloudflarestorage.com`,
    pathStyle: Boolean(custom),
  };
}

export function isAudioStorageConfigured(env: Env = process.env): boolean {
  return r2Config(env) !== null;
}

type S3 = { mod: any; client: any; bucket: string };
let cached: Promise<S3 | null> | null = null;

async function getS3(): Promise<S3 | null> {
  const cfg = r2Config();
  if (!cfg) return null;
  if (cached) return cached;

  cached = (async () => {
    try {
      const name = "@aws-sdk/client-s3"; // en variable para que el servidor arranque aunque no esté instalado
      const mod: any = await import(name);
      const client = new mod.S3Client({
        region: "auto", // obligatorio para el SDK; R2 no lo usa
        endpoint: cfg.endpoint,
        forcePathStyle: cfg.pathStyle,
        credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey },
        // R2 no necesita las sumas de verificación extra que agregan las versiones nuevas del SDK.
        requestChecksumCalculation: "WHEN_REQUIRED",
        responseChecksumValidation: "WHEN_REQUIRED",
      });
      return { mod, client, bucket: cfg.bucket };
    } catch (error) {
      console.error("[audio] no se pudo cargar el SDK de R2:", error instanceof Error ? error.message : error);
      cached = null;
      return null;
    }
  })();
  return cached;
}

export async function putAudio(key: string, bytes: Buffer, contentType: string): Promise<void> {
  const s3 = await getS3();
  if (!s3) throw new Error("El almacenamiento de audios no está configurado.");
  await s3.client.send(
    new s3.mod.PutObjectCommand({
      Bucket: s3.bucket,
      Key: key,
      Body: bytes,
      ContentType: contentType,
      CacheControl: "private, max-age=3600",
    })
  );
}

// null = el archivo ya no existe (venció o se borró).
export async function getAudio(key: string): Promise<Buffer | null> {
  const s3 = await getS3();
  if (!s3) return null;
  try {
    const out = await s3.client.send(new s3.mod.GetObjectCommand({ Bucket: s3.bucket, Key: key }));
    return Buffer.from(await out.Body.transformToByteArray());
  } catch (error: any) {
    if (error?.name === "NoSuchKey" || error?.$metadata?.httpStatusCode === 404) return null;
    throw error;
  }
}

export async function deleteAudio(key: string): Promise<void> {
  const s3 = await getS3();
  if (!s3) return;
  await s3.client.send(new s3.mod.DeleteObjectCommand({ Bucket: s3.bucket, Key: key }));
}

// Borra del bucket todo lo que tenga más de `cutoff`, aunque ya no haya mensaje que lo apunte
// (por ejemplo si el mensaje se borró antes). Devuelve cuántos archivos se borraron.
export async function sweepExpiredObjects(cutoff: Date, maxDeletes = 1000): Promise<number> {
  const s3 = await getS3();
  if (!s3) return 0;

  let deleted = 0;
  let token: string | undefined;
  do {
    const page: any = await s3.client.send(
      new s3.mod.ListObjectsV2Command({ Bucket: s3.bucket, Prefix: AUDIO_KEY_PREFIX, ContinuationToken: token })
    );
    const expired: string[] = (page.Contents ?? [])
      .filter((o: any) => o.Key && o.LastModified && new Date(o.LastModified) < cutoff)
      .map((o: any) => o.Key as string);

    if (expired.length > 0) {
      const batch = expired.slice(0, maxDeletes - deleted);
      await s3.client.send(
        new s3.mod.DeleteObjectsCommand({
          Bucket: s3.bucket,
          Delete: { Objects: batch.map((Key) => ({ Key })), Quiet: true },
        })
      );
      deleted += batch.length;
    }
    token = page.IsTruncated && deleted < maxDeletes ? page.NextContinuationToken : undefined;
  } while (token);

  return deleted;
}
