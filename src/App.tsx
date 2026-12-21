import React, { useState, useEffect, useRef } from 'react';
import { Navbar } from './components/Navbar';
import { Sidebar } from './components/Sidebar';
import { ChatArea } from './components/ChatArea';
import { Planes } from './components/Planes';
import { E2EESettingsModal } from './components/E2EESettingsModal';
import { SettingsModal } from './components/SettingsModal';
import { AuthModal } from './components/AuthModal';
import { AudioVoiceModal } from './components/AudioVoiceModal';
import { CallModal, ActiveCall } from './components/CallModal';
import { LegalTermsModal } from './components/LegalTermsModal';
import { ProfileModal } from './components/ProfileModal';
import { SplashScreen } from './components/SplashScreen';
import { User, Channel, Message, LanguageCode } from './types';
import { api } from './services/api';
import { realtimeChat } from './services/sse';
import { findNewIncoming, mergeMessages } from './utils/messages';
import { syncPushSubscription } from './utils/push';
import {
  announceIncoming,
  installAudioUnlock,
  installVisibilityReset,
  registerServiceWorker,
} from './utils/notify';
import { playNotificationSound } from './utils/audio';

// Llamadas y videollamadas persona a persona (WebRTC). El servidor solo pasa las
// señales para que los dos teléfonos se encuentren y no guarda nada. Para apagarlas
// todas: false aquí y CALLS_ENABLED = false en server/call-rules.ts.
const CALLS_ENABLED = true;

// Clave aleatoria fuerte para un canal cifrado (antes: 6 caracteres de Math.random).
function generatePassphrase(): string {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

export default function App() {
  // El perfil guardado solo sirve para pintar rápido: la sesión real se verifica
  // con el servidor al abrir (ver más abajo).
  const [currentUser, setCurrentUser] = useState<User | null>(() => {
    const saved = localStorage.getItem('jcv_user');
    if (saved) {
      try {
        return JSON.parse(saved);
      } catch (e) {
        return null;
      }
    }
    return null;
  });

  const [selectedLanguage, setSelectedLanguage] = useState<LanguageCode>(() => {
    return currentUser?.preferredLanguage || 'es';
  });

  const [users, setUsers] = useState<User[]>([]);
  const [channels, setChannels] = useState<Channel[]>([]);
  const [activeChannelId, setActiveChannelId] = useState<string>('');
  const [messages, setMessages] = useState<Message[]>([]);
  const [isSending, setIsSending] = useState(false);
  const [typingUsers, setTypingUsers] = useState<{ userId: string; userName: string }[]>([]);

  // WebRTC Active Call state
  const [activeCall, setActiveCall] = useState<ActiveCall | null>(null);
  const activeCallRef = useRef<ActiveCall | null>(null);
  activeCallRef.current = activeCall;
  const startingCallRef = useRef(false);
  const checkingCallRef = useRef(false);
  const checkPendingCallRef = useRef<() => void>(() => {});

  // Claves de los canales cifrados. Viven solo en este dispositivo.
  const [channelPassphrases, setChannelPassphrases] = useState<Record<string, string>>(() => {
    const saved = localStorage.getItem('jcv_e2ee_passphrases');
    if (saved) {
      try {
        return JSON.parse(saved);
      } catch (e) {
        // ignore
      }
    }
    return {};
  });

  const [siliconFlowStatus, setSiliconFlowStatus] = useState<any>(null);
  const [selectedModel, setSelectedModel] = useState<string>('default');

  // Modal open states
  const [isAuthOpen, setIsAuthOpen] = useState(false);
  const [isSubscriptionOpen, setIsSubscriptionOpen] = useState(false);
  const [isLegalTermsOpen, setIsLegalTermsOpen] = useState(false);
  const [isProfileOpen, setIsProfileOpen] = useState(false);
  const [isE2EESettingsOpen, setIsE2EESettingsOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isVoiceModalOpen, setIsVoiceModalOpen] = useState(false);
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);
  const [existingCallStream, setExistingCallStream] = useState<MediaStream | null>(null);

  const lastTypingRef = useRef(0);

  // Estado de la conexión en vivo y actualización de respaldo.
  const [liveConnected, setLiveConnected] = useState(false);
  const [liveReason, setLiveReason] = useState('');
  const [showOffline, setShowOffline] = useState(false);
  const refreshRef = useRef<(() => void) | null>(null);
  const messagesRef = useRef<Message[]>([]);

  // Enlace de recuperación de cuenta (/?reset=...).
  const [resetToken, setResetToken] = useState<string | null>(null);

  // Sync current user to localStorage
  useEffect(() => {
    if (currentUser) {
      localStorage.setItem('jcv_user', JSON.stringify(currentUser));
    } else {
      localStorage.removeItem('jcv_user');
    }
  }, [currentUser]);

  // Sync passphrases to localStorage
  useEffect(() => {
    localStorage.setItem('jcv_e2ee_passphrases', JSON.stringify(channelPassphrases));
  }, [channelPassphrases]);

  // Avisos: se despierta el audio con el primer toque, se borra el número de no leídos
  // al volver a la aplicación y se registra el servicio de avisos del sistema.
  useEffect(() => {
    installAudioUnlock();
    installVisibilityReset();
    void registerServiceWorker();

    // Al tocar un aviso con la app ya abierta, se va a ese canal.
    const onSwMessage = (event: MessageEvent) => {
      if (event.data?.type === 'open-channel' && typeof event.data.channelId === 'string') {
        setActiveChannelId(event.data.channelId);
      } else if (event.data?.type === 'check-call') {
        // Tocaron el aviso de una llamada con la app abierta pero atrás.
        checkPendingCallRef.current();
      }
    };
    navigator.serviceWorker?.addEventListener('message', onSwMessage);
    return () => navigator.serviceWorker?.removeEventListener('message', onSwMessage);
  }, []);

  // Con sesión: los avisos de este aparato se ligan a la cuenta actual.
  useEffect(() => {
    if (currentUser?.id) void syncPushSubscription();
  }, [currentUser?.id]);

  // Copia de los mensajes visibles para comparar sin esperar al siguiente dibujo.
  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  // 0) Enlace de recuperación de cuenta: /?reset=<64 caracteres>.
  // Se lee una vez y se quita de la dirección (no queda en el historial).
  useEffect(() => {
    const token = new URLSearchParams(window.location.search).get('reset');
    if (token && /^[0-9a-f]{64}$/.test(token)) {
      setResetToken(token);
      setIsAuthOpen(true);
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, []);

  // 1) Verificar la sesión con el servidor al abrir la app.
  useEffect(() => {
    let cancelled = false;

    (async () => {
      try {
        const me = await api.getMe();
        if (cancelled) return;
        setCurrentUser(me);
        setSelectedLanguage((me.preferredLanguage as LanguageCode) || 'es');
      } catch (err: any) {
        if (cancelled) return;
        // Solo se cierra la sesión si el servidor dice que no hay una válida.
        // Si fue un problema de red, se conserva lo que había.
        if (err?.status === 401) {
          setCurrentUser(null);
          setIsAuthOpen(true);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  // 2) Con sesión: cargar personas y canales, y entrar al canal del enlace /join/...
  useEffect(() => {
    if (!currentUser?.id) return;
    let cancelled = false;

    (async () => {
      try {
        setSiliconFlowStatus(await api.getSiliconFlowStatus());
      } catch (e) {
        // informativo
      }

      try {
        const peers = await api.getUsers();
        if (!cancelled) setUsers(peers);
      } catch (e) {
        // el chat funciona sin la lista
      }

      try {
        let list: Channel[] = await api.getChannels();
        let joinedId: string | null = null;

        const match = window.location.pathname.match(/\/join\/([^/]+)/);
        if (match && match[1]) {
          try {
            const joined: Channel = await api.joinChannel(decodeURIComponent(match[1]).trim());
            joinedId = joined.id;
            if (!list.some((c) => c.id === joined.id)) list = [...list, joined];
            window.history.replaceState(null, '', '/');
          } catch (e) {
            console.error('No se pudo entrar al canal del enlace:', e);
          }
        }

        if (cancelled) return;
        setChannels(list);
        setActiveChannelId((prev) => {
          if (joinedId) return joinedId;
          if (prev && list.some((c) => c.id === prev)) return prev;
          return list[0]?.id ?? '';
        });
      } catch (err) {
        console.error('Error cargando los canales:', err);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [currentUser?.id]);

  // 3) Mensajes del canal activo.
  useEffect(() => {
    if (!currentUser?.id || !activeChannelId) return;
    let cancelled = false;

    setMessages([]);
    setTypingUsers([]);

    (async () => {
      try {
        const msgs = await api.getMessages(activeChannelId);
        if (!cancelled) setMessages(msgs);
      } catch (err) {
        console.error('Error cargando los mensajes:', err);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeChannelId, currentUser?.id]);

  // 4) Conexión en tiempo real: solo con sesión.
  useEffect(() => {
    if (currentUser?.id) {
      realtimeChat.connect();
    } else {
      realtimeChat.disconnect();
    }
  }, [currentUser?.id]);

  // 4b) ¿Está viva la conexión en vivo? Al (re)conectar se actualiza de inmediato.
  useEffect(() => {
    const off = realtimeChat.on('connection_status', (status: { connected: boolean; reason?: string }) => {
      const connected = Boolean(status?.connected);
      setLiveConnected(connected);
      setLiveReason(connected ? '' : String(status?.reason ?? ''));
      if (connected) refreshRef.current?.();
    });
    return off;
  }, []);

  // El aviso de "sin conexión en vivo" solo aparece si dura más de 4 segundos.
  useEffect(() => {
    if (!currentUser?.id || liveConnected) {
      setShowOffline(false);
      return;
    }
    const timer = setTimeout(() => setShowOffline(true), 4000);
    return () => clearTimeout(timer);
  }, [currentUser?.id, liveConnected]);

  // 4c) Respaldo: si la conexión en vivo falla, se consulta cada 5 s; si funciona,
  // cada 30 s como red de seguridad. También al volver a abrir la aplicación.
  useEffect(() => {
    if (!currentUser?.id || !activeChannelId) return;
    const myId = currentUser.id;
    let cancelled = false;

    const refresh = async () => {
      try {
        const fresh = await api.fetchMessages(activeChannelId);
        if (cancelled) return;

        // También se avisa de lo que llega por esta consulta: si la conexión en vivo falla,
        // los mensajes llegan por aquí y antes no sonaban ni avisaban.
        const before = messagesRef.current;
        const merged = mergeMessages(before, fresh.messages, fresh.serverTime);
        const incoming = findNewIncoming(before, merged, myId, fresh.serverTime);

        setMessages((cur) => mergeMessages(cur, fresh.messages, fresh.serverTime));
        if (incoming.length > 0) announceIncoming(incoming[incoming.length - 1], selectedLanguage);
      } catch (e) {
        // se reintenta en la siguiente vuelta
      }
    };
    refreshRef.current = refresh;

    const interval = setInterval(refresh, liveConnected ? 30000 : 5000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      cancelled = true;
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [currentUser?.id, activeChannelId, liveConnected, selectedLanguage]);

  // 5) Eventos en tiempo real.
  useEffect(() => {
    const unsubNewMsg = realtimeChat.on('new_message', (newMsg: Message) => {
      const fromOther = Boolean(currentUser && newMsg.senderId !== currentUser.id);
      const alreadyShown = messagesRef.current.some((m) => m.id === newMsg.id);

      if (newMsg.channelId === activeChannelId) {
        setMessages((prev) => {
          if (prev.some((m) => m.id === newMsg.id)) return prev;
          return [...prev, newMsg];
        });
      }

      // Suena y avisa por cualquier mensaje de otra persona, esté en el canal que estés viendo o no.
      if (fromOther && !alreadyShown) announceIncoming(newMsg, selectedLanguage);
    });

    const unsubMsgTrans = realtimeChat.on(
      'message_translated',
      (data: { messageId: string; translations: Record<string, string>; originalText?: string }) => {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === data.messageId
              ? {
                  ...m,
                  // En una nota de voz, originalText es su transcripción.
                  ...(data.originalText ? { originalText: data.originalText } : {}),
                  translations: { ...(m.translations || {}), ...data.translations },
                }
              : m
          )
        );
      }
    );

    const unsubReaction = realtimeChat.on(
      'message_reaction',
      (data: { messageId: string; reactions: Record<string, string[]> }) => {
        setMessages((prev) =>
          prev.map((m) => (m.id === data.messageId ? { ...m, reactions: data.reactions } : m))
        );
      }
    );

    const unsubTyping = realtimeChat.on(
      'typing',
      (data: { channelId: string; userId: string; userName: string; isTyping: boolean }) => {
        if (data.channelId === activeChannelId && currentUser && data.userId !== currentUser.id) {
          setTypingUsers((prev) => {
            if (data.isTyping) {
              if (prev.some((u) => u.userId === data.userId)) return prev;
              return [...prev, { userId: data.userId, userName: data.userName }];
            }
            return prev.filter((u) => u.userId !== data.userId);
          });
        }
      }
    );

    // Solo el "timbre": entrada, contestada, rechazada y colgada. La conexión de audio y
    // video la maneja CallModal. El servidor ya garantiza que la señal es para mí.
    const unsubWebRTC = realtimeChat.on('webrtc_signal', (signal: any) => {
      if (!CALLS_ENABLED || !currentUser || signal.senderId === currentUser.id) return;

      if (signal.signalType === 'call_request') {
        if (activeCallRef.current) return; // ya estoy en una llamada
        playNotificationSound('receive');
        setActiveCall({
          callId: signal.callId,
          peerId: signal.senderId,
          channelName: signal.senderName || 'Llamada',
          callType: signal.callType === 'video' ? 'video' : 'voice',
          isCaller: false,
          status: 'incoming',
          caller: {
            id: signal.senderId,
            name: signal.senderName || 'Alguien',
            avatar: signal.senderAvatar || '',
          },
        });
      } else if (signal.signalType === 'call_accepted') {
        setActiveCall((prev) => (prev && prev.callId === signal.callId ? { ...prev, status: 'connected' } : prev));
      } else if (signal.signalType === 'call_declined') {
        if (activeCallRef.current?.callId === signal.callId) {
          setActiveCall(null);
          alert('La otra persona rechazó la llamada.');
        }
      } else if (signal.signalType === 'call_billing') {
        // El servidor descontó un minuto: se actualiza el saldo que ve quien llama.
        setActiveCall((prev) =>
          prev && prev.callId === signal.callId
            ? {
                ...prev,
                rateCentsPerMin: signal.rateCentsPerMin,
                billing: {
                  minute: signal.minute,
                  balanceCents: signal.balanceCents,
                  canCoverNext: Boolean(signal.canCoverNext),
                  free: Boolean(signal.free),
                },
              }
            : prev
        );
      } else if (signal.signalType === 'call_ended') {
        const current = activeCallRef.current;
        if (current && current.callId === signal.callId) {
          setActiveCall(null);
          if (signal.reason === 'no_balance') {
            alert(
              current.isCaller
                ? 'La llamada terminó porque se acabó tu saldo.'
                : 'La llamada terminó porque quien llamó se quedó sin saldo.'
            );
          } else if (signal.reason === 'time_limit') {
            alert('La llamada terminó: llegó al tiempo máximo de 3 horas.');
          } else if (signal.reason === 'billing_error') {
            alert('La llamada terminó por un problema técnico con el cobro.');
          }
        }
      }
    });

    const unsubDeleted = realtimeChat.on('message_deleted', (data: { messageId: string }) => {
      setMessages((prev) => prev.filter((m) => m.id !== data.messageId));
    });

    const unsubNewChan = realtimeChat.on('channel_created', (newChan: Channel) => {
      setChannels((prev) => {
        if (prev.some((c) => c.id === newChan.id)) return prev;
        return [...prev, newChan];
      });
    });

    const unsubUserUpdated = realtimeChat.on('user_updated', (updatedUser: User) => {
      setUsers((prev) => prev.map((u) => (u.id === updatedUser.id ? updatedUser : u)));
      if (currentUser && currentUser.id === updatedUser.id) {
        setCurrentUser(updatedUser);
      }
    });

    return () => {
      unsubNewMsg();
      unsubMsgTrans();
      unsubReaction();
      unsubTyping();
      unsubWebRTC();
      unsubNewChan();
      unsubDeleted();
      unsubUserUpdated();
    };
  }, [activeChannelId, currentUser, channels, selectedLanguage]);

  // ---------------- Llamadas ----------------

  // Tarifas del catálogo (se piden una vez y se guardan).
  const tariffsRef = useRef<Record<string, number> | null>(null);
  const getCallRate = async (type: 'voice' | 'video'): Promise<number | null> => {
    if (!tariffsRef.current) {
      const pricing = await api.getPricing();
      tariffsRef.current = pricing?.tariffs ?? null;
    }
    const v = tariffsRef.current?.[type === 'video' ? 'videoSameLanguageCentsPerMin' : 'callSameLanguageCentsPerMin'];
    return typeof v === 'number' ? v : null;
  };

  const handleStartCall = async (type: 'voice' | 'video', targetUser?: User, stream?: MediaStream) => {
    if (!currentUser) {
      setIsAuthOpen(true);
      return;
    }

    if (!CALLS_ENABLED) {
      alert('Las llamadas y videollamadas estarán disponibles pronto.');
      return;
    }

    if (activeCallRef.current || startingCallRef.current) return;

    // Las llamadas son de una persona con otra. Desde los botones del canal solo se
    // sabe a quién llamar si hay una sola persona más; si no, se elige en la lista.
    let target = targetUser;
    if (!target) {
      const others = users.filter((u) => u.id !== currentUser.id);
      if (others.length === 1) target = others[0];
    }
    if (!target) {
      alert('Para llamar, abre el menú ☰ y toca el teléfono o la cámara junto al nombre de la persona.');
      return;
    }

    startingCallRef.current = true;
    try {
      // La llamada se cobra por minuto iniciado: se muestra la tarifa y se pide confirmar ANTES de llamar.
      // Las cuentas de administrador no pagan: no hay tarifa que confirmar.
      let free = false;
      try {
        free = Boolean((await api.getWallet())?.freeUsage);
      } catch {
        free = false;
      }

      let rate: number | null = null;
      if (!free) {
        try {
          rate = await getCallRate(type);
        } catch {
          rate = null;
        }
        if (rate === null) {
          alert('No se pudo consultar la tarifa de la llamada. Inténtalo de nuevo.');
          return;
        }
        const price = `$${(rate / 100).toFixed(2)}`;
        const confirmed = window.confirm(
          `${type === 'video' ? 'Esta videollamada' : 'Esta llamada'} a ${target.name} cuesta ${price} por minuto iniciado y se descuenta de tu saldo.\n\nSi dura menos de 10 segundos no se cobra.\n\n¿Llamar?`
        );
        if (!confirmed) return;
      }

      const res = await api.sendWebRTCSignal({
        signalType: 'call_request',
        targetUserId: target.id,
        callType: type,
      });

      if (stream) setExistingCallStream(stream);
      playNotificationSound('send');

      setActiveCall({
        callId: res.callId,
        peerId: target.id,
        channelName: target.name,
        callType: type,
        isCaller: true,
        status: 'calling',
        rateCentsPerMin: free ? undefined : typeof res.rateCentsPerMin === 'number' ? res.rateCentsPerMin : (rate ?? undefined),
        caller: {
          id: currentUser.id,
          name: currentUser.name,
          avatar: currentUser.avatar,
        },
        targetUser: target,
      });
    } catch (err: any) {
      alert(err?.message || 'No se pudo iniciar la llamada.');
    } finally {
      startingCallRef.current = false;
    }
  };

  // Al contestar solo cambia la pantalla. CallModal prepara micrófono y conexión y,
  // cuando está listo, le avisa a quien llama (así la oferta no llega antes de tiempo).
  const handleAcceptCall = () => {
    setActiveCall((prev) => (prev && prev.status === 'incoming' ? { ...prev, status: 'connected' } : prev));
  };

  const handleEndCall = () => {
    const call = activeCallRef.current;
    setActiveCall(null);
    if (!call) return;
    api
      .sendWebRTCSignal({
        callId: call.callId,
        signalType: call.status === 'incoming' ? 'call_declined' : 'call_ended',
      })
      .catch(() => {
        // la llamada se cierra de todos modos
      });
  };

  // Si te llamaron con la app cerrada, al abrirla (o volver a ella) se pregunta al servidor
  // si todavía hay una llamada sonando y se muestra la pantalla para contestar.
  const checkPendingCall = async () => {
    if (!CALLS_ENABLED || !currentUser || activeCallRef.current || checkingCallRef.current) return;
    checkingCallRef.current = true;
    try {
      const { call } = await api.getPendingCall();
      if (call && !activeCallRef.current) {
        playNotificationSound('receive');
        setActiveCall({
          callId: call.callId,
          peerId: call.senderId,
          channelName: call.senderName || 'Llamada',
          callType: call.callType === 'video' ? 'video' : 'voice',
          isCaller: false,
          status: 'incoming',
          caller: { id: call.senderId, name: call.senderName || 'Alguien', avatar: call.senderAvatar || '' },
        });
      }
    } catch {
      // sin conexión: no pasa nada, se vuelve a revisar al regresar a la app
    } finally {
      checkingCallRef.current = false;
    }
  };
  checkPendingCallRef.current = checkPendingCall;

  useEffect(() => {
    if (!currentUser?.id) return;
    checkPendingCallRef.current();
    const onVisible = () => {
      if (document.visibilityState === 'visible') checkPendingCallRef.current();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [currentUser?.id]);

  // Nadie contesta: a los 45 s se cuelga; una llamada entrante sin atender se descarta a los 60 s.
  const handleEndCallRef = useRef(handleEndCall);
  handleEndCallRef.current = handleEndCall;
  useEffect(() => {
    if (!activeCall) return;
    if (activeCall.status === 'calling') {
      const id = window.setTimeout(() => {
        alert('No contestó.');
        handleEndCallRef.current();
      }, 45_000);
      return () => window.clearTimeout(id);
    }
    if (activeCall.status === 'incoming') {
      const id = window.setTimeout(() => handleEndCallRef.current(), 60_000);
      return () => window.clearTimeout(id);
    }
  }, [activeCall?.callId, activeCall?.status]);

  // Manejadores globales para jcv-world.js
  useEffect(() => {
    (window as any).onJcvConnectToRoom = (stream: MediaStream, isVideo: boolean) => {
      handleStartCall(isVideo ? 'video' : 'voice', undefined, stream);
    };
    (window as any).onJcvEndCall = () => {
      handleEndCall();
    };
  }, [activeChannelId, currentUser, channels]);

  // ---------------- Mensajes ----------------

  // Quién envía lo decide el servidor con la sesión; aquí solo va el contenido.
  const handleSendMessage = async (params: {
    text: string;
    isE2EE: boolean;
    isAudio?: boolean;
    audioBase64?: string;
    audioDuration?: number;
    encryptedPayload?: any;
    skipTranslation?: boolean;
  }) => {
    if (!currentUser || !activeChannelId) return;
    setIsSending(true);

    try {
      const sent = await api.sendMessage({
        channelId: activeChannelId,
        text: params.text,
        isE2EE: params.isE2EE,
        encryptedPayload: params.encryptedPayload,
        isAudio: params.isAudio,
        audioBase64: params.audioBase64,
        audioDuration: params.audioDuration,
      });

      if (sent && sent.id) {
        setMessages((prev) => (prev.some((m) => m.id === sent.id) ? prev : [...prev, sent]));
      }
    } catch (err: any) {
      console.error('Failed to send message:', err);
      alert('Error al enviar mensaje: ' + err.message);
    } finally {
      setIsSending(false);
    }
  };

  // "Está escribiendo": máximo un aviso cada 3 segundos.
  const handleTyping = (isTyping: boolean) => {
    if (!currentUser || !activeChannelId) return;

    const now = Date.now();
    if (isTyping && now - lastTypingRef.current < 3000) return;
    lastTypingRef.current = isTyping ? now : 0;

    api.sendTyping(activeChannelId, isTyping).catch(() => {});
  };

  const handleReaction = async (messageId: string, emoji: string) => {
    if (!currentUser) return;
    try {
      const reactions = await api.toggleReaction(messageId, emoji);
      setMessages((prev) => prev.map((m) => (m.id === messageId ? { ...m, reactions } : m)));
    } catch (err) {
      console.error('Reaction error:', err);
    }
  };

  const handleCreateChannel = async (
    name: string,
    description: string,
    isE2EE: boolean,
    isPrivate: boolean = true
  ) => {
    try {
      const newChan: Channel = await api.createChannel(name, description, isE2EE, isPrivate);
      setChannels((prev) => (prev.some((c) => c.id === newChan.id) ? prev : [...prev, newChan]));
      setActiveChannelId(newChan.id);

      if (isE2EE) {
        setChannelPassphrases((prev) => ({ ...prev, [newChan.id]: generatePassphrase() }));
      }
    } catch (err: any) {
      console.error('Error creating channel:', err);
      alert('Error al crear canal: ' + err.message);
    }
  };

  // Borra un mensaje para todos (el tuyo; un administrador puede borrar cualquiera).
  const handleDeleteMessage = async (messageId: string) => {
    if (!window.confirm('¿Borrar este mensaje para todos? No se puede deshacer.')) return;
    try {
      await api.deleteMessage(messageId);
      setMessages((prev) => prev.filter((m) => m.id !== messageId));
    } catch (err: any) {
      alert(err.message || 'No se pudo borrar el mensaje.');
    }
  };

  // Tras cambiar o quitar la foto: se actualiza tu perfil y se piden los mensajes
  // otra vez (así tus mensajes anteriores muestran la foto nueva).
  const handleProfileUpdated = (updated: User) => {
    setCurrentUser(updated);
    setUsers((prev) => prev.map((u) => (u.id === updated.id ? { ...u, avatar: updated.avatar } : u)));
    refreshRef.current?.();
  };

  // Cierra la sesión también en el servidor.
  const handleLogout = async () => {
    try {
      await api.logout();
    } catch (e) {
      // se cierra localmente de todos modos
    }
    realtimeChat.disconnect();
    setCurrentUser(null);
    setMessages([]);
    setChannels([]);
    setUsers([]);
    setActiveChannelId('');
    setIsAuthOpen(true);
  };

  const activeChannel = channels.find((c) => c.id === activeChannelId) || channels[0];
  const activePassphrase = activeChannel ? channelPassphrases[activeChannel.id] || '' : '';

  return (
    <div className="min-h-screen bg-[#09090b] text-[#f8fafc] flex flex-col font-sans select-none">
      <SplashScreen />

      {currentUser && showOffline && (
        <div
          role="status"
          className="fixed bottom-36 left-1/2 -translate-x-1/2 z-40 px-3 py-1.5 rounded-full bg-amber-950/90 border border-amber-500/40 text-amber-200 text-[11px] shadow-lg"
        >
          Sin conexión en vivo · actualizando cada 5 s
          {liveReason && <span className="block text-[10px] opacity-80 text-center">{liveReason}</span>}
        </div>
      )}

      <Navbar
        currentUser={currentUser}
        selectedLanguage={selectedLanguage}
        onLanguageChange={setSelectedLanguage}
        activeChannelName={activeChannel?.name || 'general-fānyì'}
        isE2EEEnabled={Boolean(activeChannel?.isE2EE)}
        onStartVoiceCall={() => handleStartCall('voice')}
        onStartVideoCall={() => handleStartCall('video')}
        onOpenE2EESettings={() => setIsE2EESettingsOpen(true)}
        onOpenSubscription={() => setIsSubscriptionOpen(true)}
        onOpenSettings={() => setIsSettingsOpen(true)}
        onOpenAuth={() => setIsAuthOpen(true)}
        onLogout={handleLogout}
        onOpenLegal={() => setIsLegalTermsOpen(true)}
        onOpenProfile={() => setIsProfileOpen(true)}
      />

      <div className="flex-1 flex overflow-hidden">
        <Sidebar
          channels={channels}
          activeChannelId={activeChannelId}
          onSelectChannel={setActiveChannelId}
          users={users}
          currentUser={currentUser}
          onSwitchUser={() => {
            /* Cambiar de persona ya no existe: cada quien entra con su cuenta. */
          }}
          onCreateChannel={handleCreateChannel}
          isMobileOpen={isMobileSidebarOpen}
          onCloseMobile={() => setIsMobileSidebarOpen(false)}
          onCallUser={(u, type) => handleStartCall(type, u)}
        />

        <ChatArea
          channel={activeChannel}
          messages={messages}
          currentUser={currentUser}
          viewerLanguage={selectedLanguage}
          onLanguageChange={setSelectedLanguage}
          onOpenMobileSidebar={() => setIsMobileSidebarOpen(true)}
          onOpenE2EESettings={() => setIsE2EESettingsOpen(true)}
          channelPassphrase={activePassphrase}
          isSending={isSending}
          onSendMessage={handleSendMessage}
          typingUsers={typingUsers}
          onTyping={handleTyping}
          onReaction={handleReaction}
          onDeleteMessage={handleDeleteMessage}
          onStartVoiceCall={() => handleStartCall('voice')}
          onStartVideoCall={() => handleStartCall('video')}
          onOpenSubscription={() => setIsSubscriptionOpen(true)}
        />
      </div>

      <CallModal
        activeCall={activeCall}
        currentUser={currentUser}
        passphrase={activePassphrase}
        existingStream={existingCallStream}
        onEndCall={handleEndCall}
        onAcceptIncomingCall={handleAcceptCall}
      />

      <Planes
        isOpen={isSubscriptionOpen}
        onClose={() => setIsSubscriptionOpen(false)}
        currentUser={currentUser}
        onOpenLegal={() => {
          setIsSubscriptionOpen(false);
          setIsLegalTermsOpen(true);
        }}
      />

      <E2EESettingsModal
        isOpen={isE2EESettingsOpen}
        onClose={() => setIsE2EESettingsOpen(false)}
        channelName={activeChannel?.name || 'Canal'}
        currentPassphrase={activePassphrase}
        onSavePassphrase={(newKey) => {
          if (activeChannel) {
            setChannelPassphrases((prev) => ({
              ...prev,
              [activeChannel.id]: newKey,
            }));
          }
        }}
      />

      <SettingsModal
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        siliconFlowStatus={siliconFlowStatus}
        selectedModel={selectedModel}
        onSelectModel={setSelectedModel}
        onOpenLegal={() => setIsLegalTermsOpen(true)}
        isLoggedIn={Boolean(currentUser)}
      />

      <AudioVoiceModal
        isOpen={isVoiceModalOpen}
        onClose={() => setIsVoiceModalOpen(false)}
        userLanguage={currentUser?.preferredLanguage || 'es'}
        onSendVoiceMessage={(text, audioBase64, duration) => {
          handleSendMessage({
            text,
            isE2EE: Boolean(activeChannel?.isE2EE),
            isAudio: true,
            audioBase64,
            audioDuration: duration,
          });
        }}
      />

      <ProfileModal
        isOpen={isProfileOpen}
        onClose={() => setIsProfileOpen(false)}
        currentUser={currentUser}
        onUpdated={handleProfileUpdated}
      />

      <AuthModal
        isOpen={isAuthOpen}
        onClose={() => setIsAuthOpen(false)}
        resetToken={resetToken}
        onResetDone={() => setResetToken(null)}
        onLoginSuccess={(user) => {
          setCurrentUser(user);
          setSelectedLanguage((user.preferredLanguage as LanguageCode) || 'es');
        }}
      />

      {/* NOTA: el final de este archivo se reconstruyó; compáralo con el tuyo. */}
      <LegalTermsModal isOpen={isLegalTermsOpen} onClose={() => setIsLegalTermsOpen(false)} />
    </div>
  );
  }
