import React, { useState, useEffect, useRef } from 'react';
import {
  Phone,
  PhoneOff,
  Video,
  VideoOff,
  Mic,
  MicOff,
  ShieldCheck,
  Minimize2,
  Maximize2,
  Monitor,
  SwitchCamera,
  Sparkles,
  Volume2,
  Info,
} from 'lucide-react';
import { User } from '../types';
import { api } from '../services/api';
import { realtimeChat } from '../services/sse';
import { incrementCallQuota } from '../utils/quota';
import { t } from '../jcv-world.js';
import { CallHandshake } from '../utils/callHandshake';
import { describeCallStats, summarizeCallStats, type CallStatsSummary, type StatsSnapshot } from '../utils/callStats';

export interface ActiveCall {
  callId: string; // lo da el servidor al pedir la llamada
  peerId: string; // la otra persona
  channelName: string; // nombre que se muestra (la otra persona)
  callType: 'voice' | 'video';
  isCaller: boolean;
  status: 'calling' | 'incoming' | 'connected' | 'ended';
  caller: {
    id: string;
    name: string;
    avatar: string;
  };
  targetUser?: User;
  // Cobro (solo lo ve quien llama): tarifa por minuto y estado del saldo tras el último descuento.
  rateCentsPerMin?: number;
  billing?: { minute: number; balanceCents: number; canCoverNext: boolean; free?: boolean };
}

const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;

interface CallModalProps {
  activeCall: ActiveCall | null;
  currentUser: User | null;
  passphrase: string;
  existingStream?: MediaStream | null;
  onEndCall: () => void;
  onAcceptIncomingCall: () => void;
}

export const CallModal: React.FC<CallModalProps> = ({
  activeCall,
  currentUser,
  passphrase,
  existingStream,
  onEndCall,
  onAcceptIncomingCall,
}) => {
  const [isMuted, setIsMuted] = useState(false);
  const [isVideoDisabled, setIsVideoDisabled] = useState(activeCall?.callType === 'voice');
  const [isScreenSharing, setIsScreenSharing] = useState(false);
  const [isMinimized, setIsMinimized] = useState(false);
  const [callDuration, setCallDuration] = useState(0);
  const [audioBlocked, setAudioBlocked] = useState(false); // el navegador no dejó sonar la voz del otro
  const [showInfo, setShowInfo] = useState(false);
  const [statsLines, setStatsLines] = useState<string[]>([]);

  const localVideoRef = useRef<HTMLVideoElement>(null);
  const remoteVideoRef = useRef<HTMLVideoElement>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const peerConnectionRef = useRef<RTCPeerConnection | null>(null);
  const remoteStreamRef = useRef<MediaStream | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const timerRef = useRef<any>(null);

  // Temporizador: cuenta desde que la otra persona contesta.
  useEffect(() => {
    if (!activeCall) return;

    if (activeCall.status === 'connected') {
      timerRef.current = setInterval(() => {
        setCallDuration((prev) => prev + 1);
      }, 1000);
    } else {
      setCallDuration(0);
      clearInterval(timerRef.current);
    }

    return () => {
      clearInterval(timerRef.current);
    };
  }, [activeCall?.status]);

  // El cierre y los avisos usan siempre la versión más reciente de onEndCall.
  const onEndCallRef = useRef(onEndCall);
  onEndCallRef.current = onEndCall;

  // ------------------------------------------------------------------
  // Conexión de la llamada (WebRTC). El orden importa:
  //  1) Quien contesta prepara micrófono/cámara y conexión, y SOLO entonces avisa "listo".
  //  2) Quien llama, al recibir "listo", crea la oferta y la manda.
  //  3) Quien contesta responde. Los candidatos que lleguen antes se guardan y se aplican después.
  // Así nada se pierde aunque el permiso de cámara tarde en aceptarse.
  // Depende solo de la llamada (no de su estado) para no reiniciarse a media conexión.
  // ------------------------------------------------------------------
  const isIncoming = activeCall?.status === 'incoming';
  useEffect(() => {
    if (!activeCall || isIncoming) return;

    const callId = activeCall.callId;
    const isCaller = activeCall.isCaller;
    const callType = activeCall.callType;

    let cancelled = false;
    let pc: RTCPeerConnection | null = null;
    // Reproductor de la voz del otro: dentro de la página (oculto) para que el navegador lo trate como audio de la llamada.
    const remoteAudio = document.createElement('audio');
    remoteAudio.autoplay = true;
    remoteAudio.setAttribute('playsinline', '');
    remoteAudio.style.display = 'none';
    document.body.appendChild(remoteAudio);
    remoteAudioRef.current = remoteAudio;

    const send = (signal: Record<string, unknown>) =>
      api.sendWebRTCSignal({ callId, ...signal }).catch((err) => {
        console.warn('Señal de llamada no enviada:', err);
        throw err;
      });

    const handshake = new CallHandshake(isCaller, send);

    // Las señales de la otra persona se escuchan desde el primer momento.
    const unsubSignal = realtimeChat.on('webrtc_signal', async (signal: any) => {
      if (cancelled || signal?.callId !== callId) return;
      try {
        await handshake.onSignal(signal);
      } catch (e) {
        console.warn('Error al procesar una señal de llamada:', e);
      }
    });

    const start = async () => {
      try {
        const getMedia = async (): Promise<MediaStream> => {
          if (existingStream && existingStream.active && existingStream.getTracks().some((t) => t.readyState === 'live')) {
            return existingStream;
          }
          const globalStream = (window as any).localStream;
          if (globalStream && globalStream.active && globalStream.getTracks().some((t: any) => t.readyState === 'live')) {
            return globalStream;
          }
          let media: MediaStream;
          try {
            media = await navigator.mediaDevices.getUserMedia({
              audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
              video: callType === 'video' ? { facingMode: 'user', width: 640, height: 480 } : false,
            });
          } catch (mediaErr) {
            console.warn('Sin cámara, se intenta solo con micrófono:', mediaErr);
            media = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
          }
          localStorage.setItem('jcv_perm_granted', 'true');
          (window as any).localStream = media;
          return media;
        };

        const getIce = async (): Promise<RTCIceServer[]> => {
          try {
            const cfg = await api.getIceServers();
            if (Array.isArray(cfg?.iceServers) && cfg.iceServers.length > 0) return cfg.iceServers;
          } catch (e) {
            console.warn('Se usan los servidores de conexión por defecto:', e);
          }
          return [{ urls: 'stun:stun.l.google.com:19302' }];
        };

        const [stream, iceServers] = await Promise.all([getMedia(), getIce()]);
        if (cancelled) {
          if (stream !== existingStream) stream.getTracks().forEach((t) => t.stop());
          return;
        }

        localStreamRef.current = stream;
        if (localVideoRef.current) localVideoRef.current.srcObject = stream;

        pc = new RTCPeerConnection({ iceServers });
        peerConnectionRef.current = pc;
        stream.getTracks().forEach((track) => pc!.addTrack(track, stream));

        pc.ontrack = (event) => {
          const remote = event.streams[0];
          if (!remote) return;
          remoteStreamRef.current = remote;
          // El sonido sale siempre por este reproductor (también con la llamada minimizada).
          remoteAudio.srcObject = remote;
          remoteAudio
            .play()
            .then(() => setAudioBlocked(false))
            .catch((e: any) => {
              // El navegador exige un toque para dejar sonar el audio: se le pide a la persona.
              if (e?.name === 'NotAllowedError') setAudioBlocked(true);
            });
          if (remoteVideoRef.current) remoteVideoRef.current.srcObject = remote;
        };

        pc.onicecandidate = (event) => {
          if (event.candidate) {
            send({ signalType: 'ice_candidate', candidate: event.candidate.toJSON() }).catch(() => {});
          }
        };

        pc.onconnectionstatechange = () => {
          if (pc?.connectionState === 'failed') {
            alert('No se pudo conectar la llamada. Revisa tu conexión e inténtalo de nuevo.');
            onEndCallRef.current();
          }
        };

        // Quien contesta avisa que está listo; quien llama manda la oferta cuando el otro ya lo está.
        await handshake.attach(pc);
      } catch (err) {
        if (cancelled) return;
        console.error('Error al iniciar la llamada:', err);
        alert(
          err instanceof DOMException
            ? 'No se pudo usar el micrófono o la cámara. Revisa los permisos del navegador.'
            : (err instanceof Error && err.message) || 'No se pudo iniciar la llamada.'
        );
        onEndCallRef.current();
      }
    };

    start();

    return () => {
      cancelled = true;
      unsubSignal();
      remoteAudio.srcObject = null;
      remoteAudio.remove();
      remoteAudioRef.current = null;
      remoteStreamRef.current = null;
      if (localStreamRef.current) {
        localStreamRef.current.getTracks().forEach((t) => t.stop());
        localStreamRef.current = null;
      }
      (window as any).localStream = null;
      if (peerConnectionRef.current) {
        peerConnectionRef.current.close();
        peerConnectionRef.current = null;
      }
    };
  }, [activeCall?.callId, isIncoming]);

  // Cada llamada empieza limpia: antes se quedaban el micrófono "silenciado" o la cámara apagada de la llamada anterior.
  useEffect(() => {
    if (!activeCall) return;
    setIsMuted(false);
    setIsVideoDisabled(activeCall.callType === 'voice');
    setIsScreenSharing(false);
    setIsMinimized(false);
    setAudioBlocked(false);
    setShowInfo(false);
    setStatsLines([]);
  }, [activeCall?.callId]);

  // Panel de diagnóstico: cada 2 segundos lee la conexión y explica si la voz se envía y llega.
  const lastStatsRef = useRef<StatsSnapshot | null>(null);
  useEffect(() => {
    if (!showInfo || !activeCall) return;
    lastStatsRef.current = null;
    let cancelled = false;

    const sample = async () => {
      const pc = peerConnectionRef.current;
      if (!pc) return;
      try {
        const report = await pc.getStats();
        if (cancelled) return;
        const summary: CallStatsSummary = summarizeCallStats(report.values(), lastStatsRef.current);
        lastStatsRef.current = summary.snapshot;
        setStatsLines(describeCallStats(summary, { muted: isMuted, audioBlocked }));
      } catch {
        /* sin datos por ahora */
      }
    };

    sample();
    const timer = setInterval(sample, 2000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [showInfo, activeCall?.callId, isMuted, audioBlocked]);

  // Los <video> cambian al minimizar o expandir: se vuelve a conectar la imagen.
  useEffect(() => {
    if (remoteVideoRef.current && remoteStreamRef.current && remoteVideoRef.current.srcObject !== remoteStreamRef.current) {
      remoteVideoRef.current.srcObject = remoteStreamRef.current;
    }
    if (localVideoRef.current && localStreamRef.current && localVideoRef.current.srcObject !== localStreamRef.current) {
      localVideoRef.current.srcObject = localStreamRef.current;
    }
  });

  if (!activeCall) return null;

  // Se muestra siempre a la OTRA persona (quien llama se veía a sí mismo).
  const peer =
    activeCall.isCaller && activeCall.targetUser
      ? { name: activeCall.targetUser.name, avatar: activeCall.targetUser.avatar }
      : activeCall.caller;
  const initial = (peer.name?.trim()[0] || '?').toUpperCase().replace(/[<>&"']/g, '?');
  const peerAvatar =
    peer.avatar ||
    `data:image/svg+xml;utf8,${encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="#4f46e5"/><text x="50" y="66" font-size="48" text-anchor="middle" fill="#ffffff" font-family="sans-serif">${initial}</text></svg>`
    )}`;

  // Toggle Mute Audio
  const toggleMute = () => {
    if (localStreamRef.current) {
      localStreamRef.current.getAudioTracks().forEach((t) => {
        t.enabled = isMuted;
      });
      setIsMuted(!isMuted);
    }
  };

  // Toggle Video
  const toggleVideo = () => {
    if (localStreamRef.current) {
      localStreamRef.current.getVideoTracks().forEach((t) => {
        t.enabled = isVideoDisabled;
      });
      setIsVideoDisabled(!isVideoDisabled);
    }
  };

  // Share Screen
  const toggleScreenShare = async () => {
    if (isScreenSharing) {
      // Revert to camera
      try {
        const camStream = await navigator.mediaDevices.getUserMedia({ video: true });
        const camTrack = camStream.getVideoTracks()[0];
        const pc = peerConnectionRef.current;
        if (pc) {
          const sender = pc.getSenders().find((s) => s.track?.kind === 'video');
          if (sender) sender.replaceTrack(camTrack);
        }
        if (localVideoRef.current) {
          localVideoRef.current.srcObject = camStream;
        }
        setIsScreenSharing(false);
      } catch (err) {
        console.error(err);
      }
    } else {
      try {
        const screenStream = await navigator.mediaDevices.getDisplayMedia({ video: true });
        const screenTrack = screenStream.getVideoTracks()[0];
        const pc = peerConnectionRef.current;
        if (pc) {
          const sender = pc.getSenders().find((s) => s.track?.kind === 'video');
          if (sender) sender.replaceTrack(screenTrack);
        }
        if (localVideoRef.current) {
          localVideoRef.current.srcObject = screenStream;
        }
        screenTrack.onended = () => {
          setIsScreenSharing(false);
        };
        setIsScreenSharing(true);
      } catch (err) {
        console.warn('Screen share canceled:', err);
      }
    }
  };

  // Switch camera (front/back)
  const switchCamera = async () => {
    if (!localStreamRef.current) return;
    try {
      localStreamRef.current.getVideoTracks().forEach((t) => t.stop());
      const newStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment' },
      });
      const newTrack = newStream.getVideoTracks()[0];
      const pc = peerConnectionRef.current;
      if (pc) {
        const sender = pc.getSenders().find((s) => s.track?.kind === 'video');
        if (sender) sender.replaceTrack(newTrack);
      }
      if (localVideoRef.current) {
        localVideoRef.current.srcObject = newStream;
      }
    } catch (e) {
      console.warn('Camera switch error:', e);
    }
  };

  const formatTimer = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  };

  const handleHangUp = () => {
    if (callDuration > 0 && activeCall) {
      incrementCallQuota(undefined, callDuration, activeCall.callType);
    }
    onEndCall();
  };

  // ==========================================
  // INCOMING CALL VIEW
  // ==========================================
  if (activeCall.status === 'incoming') {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md">
        <div className="bg-slate-900 border border-slate-800 rounded-3xl w-full max-w-sm p-6 text-center shadow-2xl animate-in zoom-in-95">
          <div className="relative mx-auto w-20 h-20 mb-4">
            <img
              src={peerAvatar}
              alt={peer.name}
              className="w-20 h-20 rounded-full object-cover ring-4 ring-indigo-500/40"
            />
            <span className="absolute -bottom-1 -right-1 p-1.5 rounded-full bg-indigo-600 text-white shadow-md">
              {activeCall.callType === 'video' ? <Video className="w-4 h-4" /> : <Phone className="w-4 h-4" />}
            </span>
          </div>

          <h3 className="text-base font-bold text-slate-100">{peer.name}</h3>
          <p className="text-xs text-indigo-400 font-medium mt-0.5">
            Llamada entrante de {activeCall.callType === 'video' ? 'video' : 'voz'}
          </p>
          <div className="mt-2 inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 text-[11px] font-mono">
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>Cifrado de extremo a extremo</span>
          </div>

          <div className="flex items-center justify-center gap-6 mt-8">
            <button
              onClick={onEndCall}
              className="w-14 h-14 rounded-full bg-rose-600 hover:bg-rose-500 text-white flex items-center justify-center shadow-lg shadow-rose-600/30 transition-transform hover:scale-105 active:scale-95 cursor-pointer"
              title="Rechazar"
            >
              <PhoneOff className="w-6 h-6" />
            </button>
            <button
              onClick={onAcceptIncomingCall}
              className="w-14 h-14 rounded-full bg-emerald-600 hover:bg-emerald-500 text-white flex items-center justify-center shadow-lg shadow-emerald-600/30 transition-transform hover:scale-105 active:scale-95 cursor-pointer animate-pulse"
              title="Contestar"
            >
              {activeCall.callType === 'video' ? <Video className="w-6 h-6" /> : <Phone className="w-6 h-6" />}
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ==========================================
  // PICTURE-IN-PICTURE MINIMIZED VIEW
  // (Allows chatting & reading translations while talking!)
  // ==========================================
  if (isMinimized) {
    return (
      <div className="fixed bottom-5 right-5 z-50 bg-slate-900 border border-slate-700/80 rounded-2xl shadow-2xl p-3 flex items-center gap-3 w-80 animate-in slide-in-from-bottom-5">
        <div className="relative w-10 h-10 shrink-0">
          <img
            src={peerAvatar}
            alt={peer.name}
            className="w-10 h-10 rounded-full object-cover ring-2 ring-emerald-500"
          />
          <span className="absolute -bottom-0.5 -right-0.5 w-3 h-3 bg-emerald-500 rounded-full ring-2 ring-slate-900" />
        </div>

        <div className="flex-1 truncate">
          <p className="text-xs font-bold text-slate-100 truncate">{peer.name}</p>
          <div className="flex items-center gap-1.5 text-[11px] text-emerald-400 font-mono">
            <ShieldCheck className="w-3 h-3 shrink-0" />
            <span>{formatTimer(callDuration)}</span>
            {activeCall.isCaller && activeCall.billing && !activeCall.billing.canCoverNext && (
              <span className="text-amber-300">· saldo bajo</span>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            onClick={toggleMute}
            className={`p-2 rounded-xl transition-colors ${
              isMuted ? 'bg-rose-600/20 text-rose-400' : 'bg-slate-800 text-slate-300'
            }`}
          >
            {isMuted ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
          </button>
          <button
            onClick={() => setIsMinimized(false)}
            className="p-2 rounded-xl bg-slate-800 text-slate-300 hover:text-white transition-colors"
            title="Expandir llamada"
          >
            <Maximize2 className="w-4 h-4" />
          </button>
          <button
            onClick={onEndCall}
            className="p-2 rounded-xl bg-rose-600 text-white hover:bg-rose-500 transition-colors"
            title="Colgar"
          >
            <PhoneOff className="w-4 h-4" />
          </button>
        </div>
      </div>
    );
  }

  // ==========================================
  // FULL WECHAT/TELEGRAM STYLE CALL OVERLAY
  // ==========================================
  return (
    <div id="callScreen" className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-black/85 backdrop-blur-md">
      <div className="relative w-full max-w-2xl h-[85vh] max-h-[640px] bg-slate-950 border border-slate-800 rounded-3xl overflow-hidden shadow-2xl flex flex-col justify-between">
        {activeCall.isCaller && activeCall.billing && !activeCall.billing.canCoverNext && (
          <div role="alert" className="absolute top-14 inset-x-4 z-30 p-2.5 rounded-xl bg-amber-950/90 border border-amber-700 text-amber-200 text-[11px] text-center">
            Tu saldo no alcanza para otro minuto: la llamada terminará cuando se cumpla este minuto.
          </div>
        )}
        {/* Top Header Bar */}
        <div className="absolute top-0 inset-x-0 p-4 z-20 flex items-center justify-between bg-gradient-to-b from-black/80 to-transparent">
          <div className="flex items-center gap-2">
            <span
              className="flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 text-xs font-mono font-medium"
              title="Cifrado de extremo a extremo (DTLS-SRTP)"
            >
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
              <span data-i18n="encrypted">{t('encrypted')}</span>
            </span>
            <span className="text-xs font-mono text-slate-300 bg-slate-900/60 px-2 py-0.5 rounded-full border border-slate-700">
              {activeCall.status === 'calling' ? 'Llamando…' : formatTimer(callDuration)}
            </span>
            {activeCall.isCaller && activeCall.billing?.free && (
              <span className="text-[11px] font-mono text-emerald-300 bg-slate-900/60 px-2 py-0.5 rounded-full border border-slate-700">
                Sin cobro
              </span>
            )}
            {activeCall.isCaller && !activeCall.billing?.free && activeCall.rateCentsPerMin !== undefined && (
              <span className="text-[11px] font-mono text-slate-300 bg-slate-900/60 px-2 py-0.5 rounded-full border border-slate-700">
                {money(activeCall.rateCentsPerMin)}/min
                {activeCall.billing ? ` · Saldo ${money(activeCall.billing.balanceCents)}` : ''}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => setShowInfo((v) => !v)}
              className={`p-2 rounded-xl border transition-colors ${
                showInfo ? 'bg-indigo-600/30 border-indigo-500 text-indigo-200' : 'bg-slate-900/60 hover:bg-slate-800 text-slate-300 border-slate-700'
              }`}
              title="Ver si la voz se envía y llega"
            >
              <Info className="w-4 h-4" />
            </button>
            <button
              onClick={() => setIsMinimized(true)}
              className="p-2 rounded-xl bg-slate-900/60 hover:bg-slate-800 text-slate-300 border border-slate-700 transition-colors"
              title="Minimizar a Picture-in-Picture"
            >
              <Minimize2 className="w-4 h-4" />
            </button>
          </div>
        </div>

        {audioBlocked && (
          <button
            type="button"
            onClick={() =>
              remoteAudioRef.current
                ?.play()
                .then(() => setAudioBlocked(false))
                .catch(() => {})
            }
            className="absolute top-20 inset-x-4 z-30 p-3 rounded-xl bg-amber-500 text-slate-950 text-xs font-bold text-center shadow-lg"
          >
            🔊 Toca aquí para activar el sonido de la llamada
          </button>
        )}

        {showInfo && (
          <div role="status" className="absolute top-36 inset-x-4 z-30 p-3 rounded-xl bg-slate-950/95 border border-slate-700 text-[11px] leading-relaxed text-slate-200 space-y-1">
            <p className="font-bold text-white">Diagnóstico de la llamada</p>
            {(statsLines.length ? statsLines : ['Midiendo la conexión…']).map((l, i) => (
              <p key={i}>{l}</p>
            ))}
          </div>
        )}

        {/* Video / Audio Viewport */}
        <div className="relative flex-1 w-full bg-slate-900 flex items-center justify-center overflow-hidden">
          {activeCall.callType === 'video' ? (
            <>
              {/* Remote Video Stream (Main background) */}
              <video
                ref={remoteVideoRef}
                autoPlay
                playsInline
                muted
                className="w-full h-full object-cover"
              />

              {/* Local Floating Video Preview (PiP inside modal) */}
              <div className="absolute top-16 right-4 w-32 sm:w-40 aspect-video rounded-2xl overflow-hidden border-2 border-slate-700 shadow-xl bg-slate-950 z-10">
                <video
                  ref={localVideoRef}
                  autoPlay
                  playsInline
                  muted
                  className={`w-full h-full object-cover ${!isVideoDisabled ? '' : 'hidden'}`}
                />
                {isVideoDisabled && (
                  <div className="w-full h-full flex flex-col items-center justify-center bg-slate-900 text-slate-400">
                    <VideoOff className="w-6 h-6" />
                    <span className="text-[10px] mt-1">Cámara apagada</span>
                  </div>
                )}
              </div>
            </>
          ) : (
            // Voice Call Mode - Clean WeChat/Telegram Audio Avatar
            <div className="flex flex-col items-center justify-center p-8 space-y-4">
              <div className="relative">
                <div className="w-28 h-28 rounded-full ring-8 ring-indigo-500/20 overflow-hidden shadow-2xl">
                  <img
                    src={peerAvatar}
                    alt={peer.name}
                    className="w-full h-full object-cover"
                  />
                </div>
                <span className="absolute -bottom-1 -right-1 p-2 rounded-full bg-emerald-500 text-white ring-4 ring-slate-950">
                  <Phone className="w-4 h-4" />
                </span>
              </div>

              <div className="text-center">
                <h3 className="text-lg font-bold text-white">{peer.name}</h3>
                <p className="text-xs text-indigo-400 font-medium">Llamada de voz</p>
                <div className="flex items-center justify-center gap-1 mt-3">
                  {[30, 60, 90, 50, 80, 40, 70, 95, 60, 40, 75, 50].map((h, i) => (
                    <div
                      key={i}
                      className="w-1 bg-emerald-400 rounded-full animate-pulse"
                      style={{
                        height: `${h * 0.35}px`,
                        animationDelay: `${i * 0.1}s`,
                      }}
                    />
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Bottom Control Bar */}
        <div className="p-4 sm:p-6 bg-slate-950/90 border-t border-slate-800/80 flex items-center justify-center gap-3 sm:gap-4 z-20">
          {/* Mute Audio */}
          <button
            onClick={toggleMute}
            className={`w-12 h-12 rounded-2xl flex items-center justify-center transition-all ${
              isMuted
                ? 'bg-rose-600/20 text-rose-400 border border-rose-500/30'
                : 'bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700'
            }`}
            title={isMuted ? 'Activar micrófono' : 'Silenciar'}
          >
            {isMuted ? <MicOff className="w-5 h-5" /> : <Mic className="w-5 h-5" />}
          </button>

          {/* Toggle Video (if video call) */}
          {activeCall.callType === 'video' && (
            <>
              <button
                onClick={toggleVideo}
                className={`w-12 h-12 rounded-2xl flex items-center justify-center transition-all ${
                  isVideoDisabled
                    ? 'bg-rose-600/20 text-rose-400 border border-rose-500/30'
                    : 'bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700'
                }`}
                title={isVideoDisabled ? 'Encender cámara' : 'Apagar cámara'}
              >
                {isVideoDisabled ? <VideoOff className="w-5 h-5" /> : <Video className="w-5 h-5" />}
              </button>

              <button
                onClick={switchCamera}
                className="w-12 h-12 rounded-2xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 flex items-center justify-center transition-all"
                title="Cambiar cámara"
              >
                <SwitchCamera className="w-5 h-5" />
              </button>

              <button
                onClick={toggleScreenShare}
                className={`w-12 h-12 rounded-2xl flex items-center justify-center transition-all ${
                  isScreenSharing
                    ? 'bg-indigo-600 text-white'
                    : 'bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700'
                }`}
                title="Compartir pantalla"
              >
                <Monitor className="w-5 h-5" />
              </button>
            </>
          )}

          {/* Hang Up (Colgar) */}
          <button
            data-i18n="end"
            onClick={handleHangUp}
            className="w-14 h-12 px-6 rounded-2xl bg-rose-600 hover:bg-rose-500 text-white flex items-center justify-center shadow-lg shadow-rose-600/40 transition-transform active:scale-95 cursor-pointer ml-2"
            title={t('end')}
          >
            <PhoneOff className="w-5 h-5" />
          </button>
        </div>
      </div>
    </div>
  );
};
