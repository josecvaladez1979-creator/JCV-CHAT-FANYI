const TOKEN_KEY = 'jcv_token';

function getToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

function setToken(token: string | null) {
  try {
    if (token) {
      localStorage.setItem(TOKEN_KEY, token);
    } else {
      localStorage.removeItem(TOKEN_KEY);
    }
  } catch {
    // El almacenamiento puede estar bloqueado.
  }
}

function saveAuthToken(data: any) {
  const token = data?.token || data?.accessToken;

  if (token) {
    setToken(token);
  }
}

// Rutas que nunca deben disparar una renovación de sesión.
const NO_REFRESH = [
  '/api/auth/login',
  '/api/auth/register',
  '/api/auth/refresh',
  '/api/auth/logout',
];

// Si varias solicitudes fallan a la vez, solo se renueva una vez.
let refreshing: Promise<boolean> | null = null;

// El token de acceso dura 15 minutos. La cookie de renovación (7 días)
// permite obtener uno nuevo sin pedir la contraseña otra vez.
async function refreshSession(): Promise<boolean> {
  if (!refreshing) {
    refreshing = fetch('/api/auth/refresh', {
      method: 'POST',
      credentials: 'include',
    })
      .then(async (res) => {
        if (!res.ok) {
          setToken(null);
          return false;
        }
        const data = await res.json().catch(() => ({}));
        saveAuthToken(data);
        return Boolean(data?.accessToken);
      })
      .catch(() => false)
      .finally(() => {
        refreshing = null;
      });
  }

  return refreshing;
}

async function request(
  path: string,
  opts: RequestInit = {},
  retry = true
): Promise<Response> {
  const headers = new Headers(opts.headers);
  const token = getToken();

  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const res = await fetch(path, {
    ...opts,
    headers,
    credentials: 'include',
  });

  if (res.status === 401 && retry && !NO_REFRESH.includes(path)) {
    if (await refreshSession()) {
      return request(path, opts, false);
    }
  }

  return res;
}

async function jsonOrThrow(
  res: Response,
  fallback: string
): Promise<any> {
  const data = await res.json().catch(() => ({}));

  if (!res.ok) {
    const error: any = new Error(data.error || data.message || fallback);
    error.status = res.status;
    throw error;
  }

  return data;
}

const B2B_PLAN_IDS = [
  'BASIC',
  'PROFESSIONAL',
  'CORPORATE',
] as const;

type B2BPlanId = (typeof B2B_PLAN_IDS)[number];

export const api = {
  async getSiliconFlowStatus() {
    const res = await request('/api/siliconflow/status');
    return jsonOrThrow(res, 'No se pudo consultar el estado de la IA');
  },

  async translate(
    text: string,
    targetLang: string,
    sourceLang?: string,
    model?: string
  ) {
    const res = await request('/api/siliconflow/translate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text,
        targetLang,
        sourceLang,
        model,
      }),
    });

    return jsonOrThrow(res, 'Error de traducción');
  },

  async processAudio(audioBase64: string, targetLang: string) {
    const res = await request('/api/siliconflow/audio', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ audioBase64, targetLang }),
    });

    return jsonOrThrow(res, 'Error al procesar el audio');
  },

  async getChannels() {
    const res = await request('/api/chat/channels');
    const data = await jsonOrThrow(res, 'No se pudieron cargar los canales');
    return data.channels;
  },

  async createChannel(
    name: string,
    description: string,
    isE2EE = false,
    isPrivate = false
  ) {
    const res = await request('/api/chat/channels', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, description, isE2EE, isPrivate }),
    });

    const data = await jsonOrThrow(res, 'No se pudo crear el canal');
    return data.channel;
  },

  async getMessages(channelId: string) {
    const res = await request(
      '/api/chat/messages?channelId=' + encodeURIComponent(channelId)
    );

    const data = await jsonOrThrow(res, 'No se pudieron cargar los mensajes');
    return data.messages;
  },

  async sendMessage(messageData: any) {
    const res = await request('/api/chat/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(messageData),
    });

    const data = await jsonOrThrow(res, 'No se pudo enviar el mensaje');
    return data.message;
  },

  async getUsers() {
    const res = await request('/api/chat/users');
    const data = await jsonOrThrow(res, 'No se pudieron cargar los usuarios');
    return data.users;
  },

  async login(params: {
    email?: string;
    userId?: string;
    password?: string;
  }) {
    const res = await request(
      '/api/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      }
    );

    const data = await jsonOrThrow(res, 'No se pudo iniciar sesión');
    saveAuthToken(data);
    return data;
  },

  async register(data: {
    name: string;
    email: string;
    password?: string;
    preferredLanguage?: string;
    avatar?: string;
  }) {
    const res = await request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });

    const result = await jsonOrThrow(res, 'No se pudo crear la cuenta');
    saveAuthToken(result);
    return result;
  },

  // Usuario de la sesión actual (renueva el token si hace falta).
  async getMe() {
    const res = await request('/api/auth/me');
    const data = await jsonOrThrow(res, 'No se pudo verificar la sesión');
    return data.user;
  },

  // ---- Chat en tiempo real ----

  // Boleto de un solo uso (30 s) para abrir la conexión de tiempo real.
  async getStreamTicket() {
    const res = await request('/api/chat/stream-ticket', { method: 'POST' });
    const data = await jsonOrThrow(res, 'No se pudo abrir la conexión en tiempo real');
    return data.ticket as string;
  },

  async joinChannel(channelId: string) {
    const res = await request(
      '/api/chat/channels/' + encodeURIComponent(channelId) + '/join',
      { method: 'POST' }
    );
    const data = await jsonOrThrow(res, 'No se pudo entrar al canal');
    return data.channel;
  },

  async sendTyping(channelId: string, isTyping: boolean) {
    await request('/api/chat/typing', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channelId, isTyping }),
    });
  },

  async toggleReaction(messageId: string, emoji: string) {
    const res = await request(
      '/api/chat/messages/' + encodeURIComponent(messageId) + '/reactions',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ emoji }),
      }
    );
    const data = await jsonOrThrow(res, 'No se pudo reaccionar');
    return data.reactions as Record<string, string[]>;
  },

  // Mensajes con la hora del servidor (para el respaldo de actualización).
  async fetchMessages(channelId: string) {
    const res = await request('/api/chat/messages?channelId=' + encodeURIComponent(channelId));
    const data = await jsonOrThrow(res, 'No se pudieron cargar los mensajes');
    return {
      messages: data.messages as any[],
      serverTime: typeof data.serverTime === 'number' ? data.serverTime : Date.now(),
    };
  },

  async deleteMessage(messageId: string) {
    const res = await request('/api/chat/messages/' + encodeURIComponent(messageId), {
      method: 'DELETE',
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      const error: any = new Error(data.error || 'No se pudo borrar el mensaje');
      error.status = res.status;
      throw error;
    }
  },

  // Cambia la contraseña con el enlace que entregó el administrador.
  async resetPassword(token: string, password: string) {
    const res = await request('/api/auth/reset-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, password }),
    });
    return jsonOrThrow(res, 'No se pudo cambiar la contraseña');
  },

  // Foto de perfil: la imagen ya viene reducida y como JPEG (data URL).
  async uploadAvatar(imageDataUrl: string) {
    const res = await request('/api/profile/avatar', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ image: imageDataUrl }),
    });
    const data = await jsonOrThrow(res, 'No se pudo guardar la foto');
    return data.user;
  },

  async removeAvatar() {
    const res = await request('/api/profile/avatar', { method: 'DELETE' });
    const data = await jsonOrThrow(res, 'No se pudo quitar la foto');
    return data.user;
  },

  // Avisos con la aplicación cerrada (push)
  async getPushPublicKey() {
    const res = await request('/api/push/public-key');
    const data = await jsonOrThrow(res, 'Los avisos con la aplicación cerrada no están disponibles');
    return data.publicKey as string;
  },

  async subscribePush(subscription: any) {
    const res = await request('/api/push/subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ subscription }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || 'No se pudo activar el aviso');
    }
  },

  async unsubscribePush(endpoint: string) {
    const res = await request('/api/push/unsubscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ endpoint }),
    });
    if (!res.ok) throw new Error('No se pudo quitar el aviso');
  },

  // Diagnóstico de avisos: qué aparatos tiene el servidor para esta cuenta.
  // Con `endpoint` también dice si ESTE aparato está ligado a la cuenta.
  async pushStatus(endpoint?: string) {
    const res = await request('/api/push/status' + (endpoint ? `?endpoint=${encodeURIComponent(endpoint)}` : ''));
    return jsonOrThrow(res, 'No se pudo consultar el estado de los avisos') as Promise<{
      serverReady: boolean;
      devices: { service: string; userAgent: string; createdAt: string }[];
      thisDevice: 'saved' | 'other_account' | 'missing' | null;
    }>;
  },

  // Aviso de prueba (con retraso para dar tiempo de cerrar la aplicación).
  async pushTest(delaySeconds = 10) {
    const res = await request('/api/push/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ delaySeconds }),
    });
    return jsonOrThrow(res, 'No se pudo enviar el aviso de prueba');
  },

  async pushTestResult() {
    const res = await request('/api/push/test');
    return jsonOrThrow(res, 'No se pudo leer el resultado') as Promise<{
      result: null | { at: string; devices: number; sent: number; failed: number; removed: number; errors: string[]; ready: boolean };
    }>;
  },

  // Cierra la sesión en el servidor (revoca la renovación) y borra el token local.
  async logout() {
    try {
      await request('/api/auth/logout', { method: 'POST' });
    } finally {
      setToken(null);
    }
  },

  // ---- Saldo y recargas ----

  // Precios públicos: tarifas, recargas con su vigencia y el aviso de vencimiento.
  async getPricing() {
    const res = await request('/api/pricing');
    return jsonOrThrow(res, 'No se pudieron cargar los precios');
  },

  // Saldo del usuario: balanceCents, expiresAt, daysLeft, expired.
  async getWallet() {
    const res = await request('/api/wallet');
    return jsonOrThrow(res, 'No se pudo consultar tu saldo');
  },

  // Crea el pago de una recarga. El servidor decide el importe; aquí solo
  // se envía qué paquete se quiere y que el usuario aceptó el aviso.
  async createTopupCheckout(packId: string, acceptExpiryTerms: boolean) {
    const res = await request('/api/wallet/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ packId, acceptExpiryTerms }),
    });

    return jsonOrThrow(res, 'No se pudo iniciar el pago');
  },

  // ---- Heredados (se retirarán cuando se limpien los demás componentes) ----

  // Checkout B2C: conserva los identificadores de los planes individuales.
  async createCheckout(
    cycle: string,
    gateway: string,
    userId: string
  ) {
    void userId;

    const planId =
      cycle === 'anual' || cycle === '1y' || cycle === 'B2C_1Y'
        ? 'B2C_1Y'
        : cycle === 'mensual' || cycle === '1m' || cycle === 'B2C_1M'
          ? 'B2C_1M'
          : cycle === 'B2C_15D'
            ? 'B2C_15D'
            : 'B2C_15D';

    const res = await request('/api/b2c/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ planId, gateway }),
    });

    const data = await jsonOrThrow(res, 'No se pudo crear el pago B2C');

    return {
      orderId: data.orderId,
      checkoutUrl: data.url,
      cycle,
      gateway,
    };
  },

  // Lista los planes empresariales.
  async getB2BPlans() {
    const res = await request('/api/b2b/plans');
    const data = await jsonOrThrow(
      res,
      'No se pudieron cargar los planes empresariales'
    );

    return {
      ...data,
      plans: Array.isArray(data.plans)
        ? data.plans.filter((plan: any) =>
            B2B_PLAN_IDS.includes(plan.id as B2BPlanId)
          )
        : [],
    };
  },

  // Inicia el checkout de uno de los tres niveles B2B.
  async createB2BCheckout(
    companyName: string,
    planId: B2BPlanId,
    gateway: string
  ) {
    if (!B2B_PLAN_IDS.includes(planId)) {
      throw new Error('El plan empresarial seleccionado no es válido.');
    }

    if (!companyName.trim()) {
      throw new Error('Debes indicar el nombre de tu empresa.');
    }

    const res = await request('/api/b2b/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        companyName: companyName.trim(),
        planId,
        gateway,
      }),
    });

    const data = await jsonOrThrow(
      res,
      'No se pudo crear el pago empresarial'
    );

    return {
      ...data,
      orderId: data.orderId,
      url: data.url || data.checkoutUrl,
    };
  },

  async confirmSubscription(
    userId: string,
    cycle: string,
    gateway: string,
    orderId: string
  ) {
    void userId;
    void cycle;
    void gateway;

    const res = await request('/api/auth/me');
    const data = await jsonOrThrow(
      res,
      'No se pudo verificar la sesión'
    );

    return {
      success: true,
      user: data.user,
      orderId,
    };
  },

  async getVaultPlans() {
    const res = await request('/api/vault/plans');
    return jsonOrThrow(res, 'No se pudieron cargar los planes Vault');
  },

  async createVaultCheckout(
    planId: string,
    gateway = 'mercadopago',
    clientEmail?: string,
    rfc?: string
  ) {
    const res = await request('/api/vault/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        planId,
        gateway,
        clientEmail,
        rfc,
      }),
    });

    return jsonOrThrow(res, 'No se pudo iniciar el pago Vault');
  },

  async translateVaultContract(params: any) {
    const res = await request('/api/vault/translate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });

    return jsonOrThrow(res, 'No se pudo traducir el contrato');
  },

  async getVaultCertificates() {
    const res = await request('/api/vault/certificates');
    const data = await jsonOrThrow(
      res,
      'No se pudieron cargar los certificados'
    );

    return data.certificates;
  },

  async recordDestructionCertificate(params: any) {
    const res = await request('/api/vault/certificates', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });

    const data = await jsonOrThrow(
      res,
      'No se pudo registrar el certificado'
    );

    return data.certificate;
  },

  // Señales de llamada. Al pedir una llamada el servidor devuelve { callId };
  // las demás señales contestan 204 (sin cuerpo).
  async sendWebRTCSignal(signalData: any) {
    const res = await request('/api/chat/webrtc/signal', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(signalData),
    });

    if (res.status === 204) return {};
    return jsonOrThrow(res, 'No se pudo enviar la señal de llamada');
  },

  // Recuperación de contraseña: el enlace llega por correo (nunca se muestra aquí).
  async requestPasswordRecovery(email: string) {
    const res = await request('/api/auth/forgot-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    return jsonOrThrow(res, 'No se pudo enviar el correo de recuperación');
  },

  // Eliminar la cuenta y todos sus datos (pide la contraseña y la palabra ELIMINAR).
  async deleteAccount(password: string, confirm: string) {
    const res = await request('/api/account/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password, confirm }),
    });
    const data = await jsonOrThrow(res, 'No se pudo eliminar la cuenta');
    setToken(null);
    return data;
  },

  // Llamada que está sonando (para quien abre la app después de tocar el aviso).
  async getPendingCall() {
    const res = await request('/api/chat/calls/pending');
    return jsonOrThrow(res, 'No se pudo revisar si hay una llamada');
  },

  // Nota de voz: se baja con la sesión (el bucket es privado) y se devuelve una dirección local para reproducirla.
  async getAudioObjectUrl(messageId: string): Promise<string> {
    const res = await request(`/api/chat/audio/${encodeURIComponent(messageId)}`);
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || 'No se pudo cargar la nota de voz.');
    }
    return URL.createObjectURL(await res.blob());
  },

  // Servidores para conectar la llamada (STUN y, si está configurado, TURN de Cloudflare).
  async getIceServers() {
    const res = await request('/api/chat/ice-servers');
    return jsonOrThrow(res, 'No se pudieron pedir los servidores de llamada');
  },
};
