import React, { useState } from 'react';
import { X, Trash2, Loader2, AlertTriangle } from 'lucide-react';
import { api } from '../services/api';
import { restartApp, wipeLocalData } from '../utils/wipeLocalData';

interface DeleteAccountModalProps {
  isOpen: boolean;
  onClose: () => void;
}

const CONFIRM_WORD = 'ELIMINAR';

// Eliminar la cuenta es definitivo: pide la contraseña y escribir ELIMINAR.
export const DeleteAccountModal: React.FC<DeleteAccountModalProps> = ({ isOpen, onClose }) => {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isOpen) return null;

  const ready = password.length > 0 && confirm.trim().toUpperCase() === CONFIRM_WORD && !busy;

  const handleDelete = async () => {
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      await api.deleteAccount(password, confirm.trim());
      // La cuenta ya no existe: se borra también todo lo guardado en este aparato y se vuelve al inicio.
      await wipeLocalData();
      restartApp();
    } catch (err: any) {
      setError(err?.message || 'No se pudo eliminar la cuenta. Inténtalo de nuevo.');
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/80 backdrop-blur-md overflow-y-auto">
      <div className="bg-slate-900 border border-rose-900/70 rounded-3xl w-full max-w-md p-6 shadow-2xl relative my-6">
        <button
          onClick={onClose}
          disabled={busy}
          className="absolute top-4 right-4 p-2 rounded-xl text-slate-400 hover:text-slate-100 hover:bg-slate-800 transition-colors disabled:opacity-40"
          aria-label="Cerrar"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="flex items-center gap-3 mb-4">
          <div className="p-2.5 rounded-2xl bg-rose-950 border border-rose-800">
            <AlertTriangle className="w-5 h-5 text-rose-400" />
          </div>
          <h2 className="text-base font-bold text-white">Eliminar mi cuenta</h2>
        </div>

        <p className="text-xs text-slate-300 leading-relaxed mb-3">
          Esto es <strong className="text-white">definitivo</strong>. No se puede deshacer.
        </p>

        <div className="space-y-3 text-[11px] leading-relaxed mb-4">
          <div className="p-3 rounded-xl bg-slate-800/70 border border-slate-700">
            <p className="font-bold text-rose-300 mb-1">Se elimina</p>
            <ul className="list-disc pl-4 text-slate-300 space-y-0.5">
              <li>Tu cuenta, tu foto y tu correo (podrás registrarte de nuevo con él).</li>
              <li>Todos tus mensajes, reacciones y notas de voz, en la nube y en este aparato.</li>
              <li>Tus canales que nadie más usa, tus sesiones y tus avisos.</li>
              <li>Cookies, caché y datos de esta aplicación en este aparato (incluidas tus frases de cifrado: no podrás leer de nuevo tus mensajes cifrados).</li>
              <li>El saldo que no hayas usado, sin reembolso automático. Si crees que te corresponde algo, escribe a soporte antes de eliminar.</li>
            </ul>
          </div>
          <div className="p-3 rounded-xl bg-slate-800/70 border border-slate-700">
            <p className="font-bold text-amber-300 mb-1">Se conserva, sin vínculo con tu cuenta</p>
            <p className="text-slate-300">
              Los registros de pagos y facturas que la ley nos obliga a guardar. La pasarela de pagos conserva los suyos
              según sus propias obligaciones.
            </p>
          </div>
        </div>

        <div className="space-y-2.5">
          <label className="block">
            <span className="text-[11px] text-slate-400 font-semibold">Tu contraseña</span>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              disabled={busy}
              className="mt-1 w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-xs text-slate-100 focus:outline-none focus:border-rose-500"
            />
          </label>
          <label className="block">
            <span className="text-[11px] text-slate-400 font-semibold">
              Escribe <span className="font-mono text-rose-300">{CONFIRM_WORD}</span> para confirmar
            </span>
            <input
              type="text"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              autoComplete="off"
              autoCapitalize="characters"
              disabled={busy}
              className="mt-1 w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-xs text-slate-100 font-mono focus:outline-none focus:border-rose-500"
            />
          </label>
        </div>

        {error && (
          <div role="alert" className="mt-3 p-2.5 rounded-xl bg-rose-950/60 border border-rose-800 text-rose-300 text-[11px]">
            {error}
          </div>
        )}

        <div className="mt-5 flex gap-2 justify-end">
          <button
            onClick={onClose}
            disabled={busy}
            className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-100 text-xs font-bold transition-colors disabled:opacity-50 cursor-pointer"
          >
            Cancelar
          </button>
          <button
            onClick={() => void handleDelete()}
            disabled={!ready}
            className="px-4 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-bold transition-colors flex items-center gap-1.5 cursor-pointer"
          >
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
            <span>{busy ? 'Eliminando…' : 'Eliminar para siempre'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
