import React, { useEffect, useState } from 'react';
import {
  X,
  Cpu,
  Sparkles,
  CheckCircle2,
  AlertCircle,
  Play,
  RefreshCw,
  Scale,
  LifeBuoy,
  Mail,
  Copy,
  Check,
  KeyRound,
  Eraser,
  Trash2,
  ShieldAlert,
} from 'lucide-react';
import { SUPPORTED_LANGUAGES, LanguageCode } from '../types';
import { api } from '../services/api';
import { SUPPORT_EMAIL } from '../contact';
import { RecoveryRequest } from './RecoveryRequest';
import { DeleteAccountModal } from './DeleteAccountModal';
import { restartApp, wipeLocalData } from '../utils/wipeLocalData';

// Se conservan las mismas propiedades que usa App.tsx. El modelo de IA ya no
// se elige desde el navegador: lo decide el servidor.
interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  siliconFlowStatus?: any;
  selectedModel?: string;
  onSelectModel?: (model: string) => void;
  onOpenLegal?: () => void;
  isLoggedIn?: boolean;
}

const mxn = (cents: number) =>
  (cents / 100).toLocaleString('es-MX', { style: 'currency', currency: 'MXN' });

export const SettingsModal: React.FC<SettingsModalProps> = ({
  isOpen,
  onClose,
  siliconFlowStatus,
  onOpenLegal,
  isLoggedIn = false,
}) => {
  const [testText, setTestText] = useState('Hola, ¿cómo estás hoy? Bienvenido a JCV CHAT FĀNYÌ.');
  const [testTargetLang, setTestTargetLang] = useState<LanguageCode>('en');
  const [testResult, setTestResult] = useState<string | null>(null);
  const [testError, setTestError] = useState<string | null>(null);
  const [isTranslating, setIsTranslating] = useState(false);
  const [testTime, setTestTime] = useState<number | null>(null);
  const [centsPer1k, setCentsPer1k] = useState<number | null>(null);
  const [copiedEmail, setCopiedEmail] = useState(false);
  const [isDeleteOpen, setIsDeleteOpen] = useState(false);
  const [isWiping, setIsWiping] = useState(false);

  // La tarifa se lee del servidor para mostrar siempre el precio vigente.
  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    api
      .getPricing()
      .then((p: any) => {
        if (!cancelled && typeof p?.tariffs?.textTranslatedCentsPer1kChars === 'number') {
          setCentsPer1k(p.tariffs.textTranslatedCentsPer1kChars);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isOpen]);

  if (!isOpen) return null;

  // El servidor informa si la traducción está lista (activada y configurada).
  const available = Boolean(siliconFlowStatus?.enabled && siliconFlowStatus?.configured);

  const estimatedCents =
    centsPer1k !== null && testText.trim().length > 0
      ? Math.max(1, Math.ceil((testText.trim().length * centsPer1k) / 1000))
      : null;

  const mailtoHref =
    `mailto:${SUPPORT_EMAIL}` +
    `?subject=${encodeURIComponent('Soporte JCV CHAT FĀNYÌ')}` +
    `&body=${encodeURIComponent('Hola, necesito ayuda con:\n\n(Describe tu problema. No incluyas contraseñas.)')}`;

  const handleCopyEmail = async () => {
    try {
      await navigator.clipboard.writeText(SUPPORT_EMAIL);
      setCopiedEmail(true);
      setTimeout(() => setCopiedEmail(false), 2000);
    } catch {
      // Si el navegador no permite copiar, el correo está visible para copiarlo a mano.
    }
  };

  // Cierra la sesión y borra cookies, caché y datos de ESTE aparato. La cuenta sigue existiendo.
  const handleWipeDevice = async () => {
    const ok = window.confirm(
      'Se cerrará tu sesión y se borrarán las cookies, la caché y los datos de esta aplicación en este aparato (incluidas tus frases de cifrado guardadas aquí). Tu cuenta y tus mensajes en la nube no se tocan. ¿Continuar?'
    );
    if (!ok) return;
    setIsWiping(true);
    try {
      await api.logout();
    } catch {
      /* se borra de todos modos */
    }
    await wipeLocalData();
    restartApp();
  };

  const handleRunTest = async () => {
    if (!testText.trim()) return;
    setIsTranslating(true);
    setTestResult(null);
    setTestError(null);
    const start = performance.now();

    try {
      const res = await api.translate(testText, testTargetLang);
      setTestTime(Math.round(performance.now() - start));
      setTestResult(res.translatedText);
    } catch (e: any) {
      setTestError(e.message || 'No se pudo traducir.');
    } finally {
      setIsTranslating(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-md overflow-y-auto">
      <div className="bg-slate-900 border border-slate-800 rounded-3xl w-full max-w-xl p-6 sm:p-7 shadow-2xl relative my-6">
        <button
          onClick={onClose}
          className="absolute top-5 right-5 p-2 rounded-xl text-slate-400 hover:text-slate-100 hover:bg-slate-800 transition-colors"
          aria-label="Cerrar"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="flex items-center gap-3 mb-6">
          <div className="p-3 rounded-2xl bg-indigo-500/20 text-indigo-400 border border-indigo-500/30">
            <Cpu className="w-6 h-6" />
          </div>
          <div>
            <h3 className="text-lg font-bold text-slate-100">Traducción con IA</h3>
            <p className="text-xs text-slate-400">Estado del servicio y prueba rápida</p>
          </div>
        </div>

        {/* Estado real del servicio */}
        <div className="p-4 rounded-2xl bg-slate-800/80 border border-slate-700 mb-6 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-200">Traducción automática</span>
            {available ? (
              <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-400 bg-emerald-950/60 px-2 py-0.5 rounded-full border border-emerald-500/30">
                <CheckCircle2 className="w-3.5 h-3.5" />
                Disponible
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-400 bg-amber-950/60 px-2 py-0.5 rounded-full border border-amber-500/30">
                <AlertCircle className="w-3.5 h-3.5" />
                No disponible por ahora
              </span>
            )}
          </div>
          <p className="text-[11px] text-slate-400 leading-relaxed">
            Chatear en tu mismo idioma es gratis. Traducir con IA se paga con saldo
            {centsPer1k !== null && <> ({mxn(centsPer1k)} por cada 1,000 caracteres)</>}. Las
            traducciones son automáticas y pueden tener errores.
          </p>
        </div>

        {/* Prueba */}
        <div className="p-4 rounded-2xl bg-slate-950/80 border border-slate-800 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-300 flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-indigo-400" />
              Probar una traducción
            </span>
            <select
              value={testTargetLang}
              onChange={(e) => setTestTargetLang(e.target.value as LanguageCode)}
              className="text-xs bg-slate-800 border border-slate-700 text-slate-200 rounded-lg px-2 py-1"
            >
              {SUPPORTED_LANGUAGES.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.flag} {l.name}
                </option>
              ))}
            </select>
          </div>

          <div className="flex gap-2">
            <input
              type="text"
              value={testText}
              maxLength={500}
              onChange={(e) => setTestText(e.target.value)}
              className="flex-1 px-3 py-2 text-xs rounded-xl bg-slate-800 border border-slate-700 text-slate-100 focus:outline-none focus:border-indigo-500"
            />
            <button
              onClick={handleRunTest}
              disabled={isTranslating || !available}
              className="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-bold transition-colors flex items-center gap-1.5"
            >
              {isTranslating ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Play className="w-3.5 h-3.5 fill-current" />
              )}
              <span>Traducir</span>
            </button>
          </div>

          <p className="text-[10px] text-slate-500">
            La prueba se cobra de tu saldo
            {estimatedCents !== null && <> (unos {mxn(estimatedCents)})</>}.
          </p>

          {testError && (
            <div role="alert" className="p-3 rounded-xl bg-rose-950/60 border border-rose-800 text-rose-300 text-xs">
              {testError}
            </div>
          )}

          {testResult && (
            <div className="p-3 rounded-xl bg-slate-900 border border-slate-700/80 text-xs text-slate-100 flex items-start justify-between gap-2">
              <div className="space-y-1">
                <span className="text-[10px] text-indigo-400 font-semibold uppercase block">
                  Resultado
                </span>
                <p className="font-medium text-sm text-white">{testResult}</p>
              </div>
              {testTime !== null && (
                <span className="text-[10px] text-slate-400 font-mono shrink-0">{testTime} ms</span>
              )}
            </div>
          )}
        </div>

        {/* Ayuda y soporte */}
        <div className="mt-5 p-4 rounded-2xl bg-slate-800/60 border border-slate-700 space-y-2.5">
          <div className="flex items-center gap-2 text-xs font-bold text-slate-200">
            <LifeBuoy className="w-4 h-4 text-emerald-400" />
            <span>Ayuda y soporte</span>
          </div>
          <div className="p-3 rounded-xl bg-slate-900/70 border border-slate-700 space-y-2">
            <div className="flex items-center gap-1.5 text-[11px] font-bold text-slate-200">
              <KeyRound className="w-3.5 h-3.5 text-indigo-400" />
              <span>¿Olvidaste tu contraseña?</span>
            </div>
            <p className="text-[11px] text-slate-400 leading-relaxed">
              Escribe tu correo y recibirás al instante un enlace para elegir una contraseña nueva.
            </p>
            <RecoveryRequest />
          </div>
          <p className="text-[11px] text-slate-400 leading-relaxed">
            ¿Tienes un problema, una duda o una solicitud sobre tus datos? Escríbenos. Nunca te pediremos tu contraseña.
          </p>
          <div className="flex flex-wrap gap-2">
            <a
              href={mailtoHref}
              className="px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition-colors flex items-center gap-1.5"
            >
              <Mail className="w-3.5 h-3.5" />
              <span>Escribir a soporte</span>
            </a>
            <button
              type="button"
              onClick={handleCopyEmail}
              className="px-3 py-2 rounded-xl bg-slate-700 hover:bg-slate-600 text-slate-100 text-xs font-semibold transition-colors flex items-center gap-1.5 cursor-pointer"
            >
              {copiedEmail ? <Check className="w-3.5 h-3.5 text-emerald-300" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedEmail ? 'Copiado' : 'Copiar correo'}</span>
            </button>
          </div>
          <p className="text-[11px] text-slate-500 font-mono break-all select-text">{SUPPORT_EMAIL}</p>
        </div>

        {isLoggedIn && (
          <div className="mt-5 p-4 rounded-2xl bg-slate-800/60 border border-slate-700 space-y-2.5">
            <div className="flex items-center gap-2 text-xs font-bold text-slate-200">
              <ShieldAlert className="w-4 h-4 text-amber-400" />
              <span>Cuenta y privacidad</span>
            </div>
            <button
              type="button"
              onClick={() => void handleWipeDevice()}
              disabled={isWiping}
              className="w-full px-3 py-2.5 rounded-xl bg-slate-700 hover:bg-slate-600 disabled:opacity-60 text-slate-100 text-xs font-semibold transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Eraser className="w-3.5 h-3.5" />
              <span>{isWiping ? 'Borrando…' : 'Cerrar sesión y borrar datos de este aparato'}</span>
            </button>
            <button
              type="button"
              onClick={() => setIsDeleteOpen(true)}
              className="w-full px-3 py-2.5 rounded-xl bg-rose-950 hover:bg-rose-900 border border-rose-800 text-rose-300 text-xs font-bold transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Eliminar mi cuenta y todos mis datos</span>
            </button>
          </div>
        )}

        <div className="mt-5 pt-3 border-t border-slate-800 flex items-center justify-between">
          {onOpenLegal ? (
            <button
              onClick={() => {
                onClose();
                onOpenLegal();
              }}
              className="text-xs text-amber-400 hover:text-amber-300 font-semibold underline flex items-center gap-1.5 cursor-pointer"
            >
              <Scale className="w-3.5 h-3.5" />
              <span>Términos y aviso de privacidad</span>
            </button>
          ) : (
            <div />
          )}

          <button
            onClick={onClose}
            className="px-5 py-2.5 text-xs font-bold rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white shadow-md shadow-indigo-600/30 transition-colors cursor-pointer"
          >
            Aceptar
          </button>
        </div>
      </div>
      <DeleteAccountModal isOpen={isDeleteOpen} onClose={() => setIsDeleteOpen(false)} />
    </div>
  );
};
