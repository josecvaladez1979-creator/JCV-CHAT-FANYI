// ========================================================
// DIAGNÓSTICO DE LA LLAMADA
// Lee las estadísticas de la conexión (WebRTC) y dice en palabras llanas:
//  · si tu voz se está ENVIANDO,
//  · si la voz de la otra persona está LLEGANDO,
//  · por dónde va la llamada (directa entre los dos teléfonos o a través del servidor TURN).
// Así se distingue "no se envía" (problema del micrófono) de "llega pero no suena" (volumen o altavoz).
// ========================================================

export type StatsSnapshot = { audioSent: number; audioReceived: number };

export type CallStatsSummary = {
  sendingAudio: boolean | null; // null = todavía no hay dos muestras para comparar
  receivingAudio: boolean | null;
  route: 'direct' | 'relay' | 'unknown';
  rttMs: number | null;
  snapshot: StatsSnapshot;
};

type Stat = Record<string, any>;

export function summarizeCallStats(report: Iterable<Stat>, previous: StatsSnapshot | null): CallStatsSummary {
  const stats: Stat[] = Array.from(report);
  const byId = new Map<string, Stat>(stats.filter((s) => s.id).map((s) => [s.id, s]));

  let audioSent = 0;
  let audioReceived = 0;
  for (const s of stats) {
    const isAudio = s.kind === 'audio' || s.mediaType === 'audio';
    if (s.type === 'outbound-rtp' && isAudio) audioSent += Number(s.bytesSent) || 0;
    if (s.type === 'inbound-rtp' && isAudio) audioReceived += Number(s.bytesReceived) || 0;
  }

  // La pareja de direcciones que está en uso: la que marca la conexión como elegida, o la nominada con éxito.
  const transport = stats.find((s) => s.type === 'transport' && s.selectedCandidatePairId);
  const selectedPair =
    (transport && byId.get(transport.selectedCandidatePairId)) ||
    stats.find((s) => s.type === 'candidate-pair' && (s.selected || (s.nominated && s.state === 'succeeded')));

  let route: CallStatsSummary['route'] = 'unknown';
  let rttMs: number | null = null;
  if (selectedPair) {
    const local = byId.get(selectedPair.localCandidateId);
    const remote = byId.get(selectedPair.remoteCandidateId);
    if (local || remote) {
      route = local?.candidateType === 'relay' || remote?.candidateType === 'relay' ? 'relay' : 'direct';
    }
    if (typeof selectedPair.currentRoundTripTime === 'number') {
      rttMs = Math.round(selectedPair.currentRoundTripTime * 1000);
    }
  }

  return {
    sendingAudio: previous ? audioSent > previous.audioSent : null,
    receivingAudio: previous ? audioReceived > previous.audioReceived : null,
    route,
    rttMs,
    snapshot: { audioSent, audioReceived },
  };
}

// Frases para mostrar en pantalla (en español claro).
export function describeCallStats(
  s: CallStatsSummary,
  context: { muted: boolean; audioBlocked: boolean }
): string[] {
  const lines: string[] = [];

  if (s.sendingAudio === null) {
    lines.push('Midiendo la conexión…');
    return lines;
  }

  lines.push(
    s.sendingAudio
      ? 'Tu voz: se está enviando ✓'
      : context.muted
      ? 'Tu voz: NO se envía porque tienes el micrófono silenciado.'
      : 'Tu voz: NO se está enviando ✗. Revisa que el navegador tenga permiso de micrófono.'
  );

  if (s.receivingAudio) {
    lines.push('Voz de la otra persona: llega ✓');
    lines.push(
      context.audioBlocked
        ? 'El navegador bloqueó el sonido: toca el aviso amarillo para activarlo.'
        : 'Si la ves llegar y no la oyes, sube el volumen del teléfono (el de llamada y el multimedia) y revisa que no esté en un altavoz o audífono distinto.'
    );
  } else {
    lines.push('Voz de la otra persona: NO está llegando ✗. Pídele que revise su micrófono.');
  }

  lines.push(
    s.route === 'relay'
      ? `Conexión: a través del servidor (TURN)${s.rttMs !== null ? `, ${s.rttMs} ms` : ''}`
      : s.route === 'direct'
      ? `Conexión: directa entre los dos teléfonos${s.rttMs !== null ? `, ${s.rttMs} ms` : ''}`
      : 'Conexión: aún sin determinar'
  );
  return lines;
}
