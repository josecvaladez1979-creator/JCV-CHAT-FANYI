import React, { useEffect, useState } from 'react';
import { Mail, Loader2, CheckCircle2 } from 'lucide-react';
import { api } from '../services/api';

interface RecoveryRequestProps {
  initialEmail?: string;
}

// Recuperar la contraseña sin esperar a nadie: la persona escribe su correo y el enlace le llega a su
// bandeja. El enlace nunca se muestra en pantalla (así nadie puede pedirlo para la cuenta de otra persona).
// No usa <form> para poder ir dentro del formulario de inicio de sesión.
export const RecoveryRequest: React.FC<RecoveryRequestProps> = ({ initialEmail = '' }) => {
  const [email, setEmail] = useState(initialEmail);
  const [status, setStatus] = useState<'idle' | 'sending' | 'sent'>('idle');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [wait, setWait] = useState(0);

  // Para volver a pedirlo hay que esperar un minuto.
  useEffect(() => {
    if (wait <= 0) return;
    const id = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(id);
  }, [wait]);

  const send = async () => {
    if (status === 'sending' || wait > 0) return;
    setError(null);
    setStatus('sending');
    try {
      const res = await api.requestPasswordRecovery(email.trim());
      setMessage(res?.message || 'Si ese correo está registrado, te enviamos un enlace.');
      setStatus('sent');
      setWait(60);
    } catch (err: any) {
      setError(err?.message || 'No se pudo enviar el correo. Inténtalo de nuevo.');
      setStatus('idle');
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        <input
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void send();
            }
          }}
          placeholder="Tu correo registrado"
          autoComplete="email"
          inputMode="email"
          className="flex-1 min-w-0 px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-indigo-500"
        />
        <button
          type="button"
          onClick={() => void send()}
          disabled={status === 'sending' || wait > 0 || email.trim().length < 6}
          className="px-3 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-bold transition-colors flex items-center gap-1.5 cursor-pointer shrink-0"
        >
          {status === 'sending' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Mail className="w-3.5 h-3.5" />}
          <span>{wait > 0 ? `Reenviar (${wait})` : status === 'sent' ? 'Reenviar' : 'Enviar enlace'}</span>
        </button>
      </div>

      {status === 'sent' && message && (
        <div role="status" className="p-2.5 rounded-xl bg-emerald-950/50 border border-emerald-800 text-emerald-300 text-[11px] leading-relaxed flex gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0 mt-px" />
          <span>{message}</span>
        </div>
      )}
      {error && (
        <div role="alert" className="p-2.5 rounded-xl bg-rose-950/60 border border-rose-800 text-rose-300 text-[11px]">
          {error}
        </div>
      )}
    </div>
  );
};
