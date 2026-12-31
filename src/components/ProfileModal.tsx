import React, { useEffect, useRef, useState } from 'react';
import { X, Camera, Trash2, Loader2, Check, Bell, Volume2, Download } from 'lucide-react';
import { User } from '../types';
import { api } from '../services/api';
import { getSoundEnabled, playReceiveSound, setSoundEnabled } from '../utils/notify';
import { PushStatus, currentPushEndpoint, disablePush, enablePush, getPushStatus } from '../utils/push';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface ProfileModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentUser: User | null;
  onUpdated: (user: User) => void;
}

const SIZE = 256; // píxeles por lado
const TARGET_BYTES = 50 * 1024; // objetivo de peso (el servidor acepta hasta 80 KB)
const MAX_INPUT_BYTES = 15 * 1024 * 1024;

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('No se pudo leer la foto.'));
    reader.readAsDataURL(file);
  });
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('No se pudo abrir esa imagen. Prueba con una foto JPG o PNG.'));
    img.src = src;
  });
}

// Recorta la foto al centro en cuadrado, la reduce a 256 px y la guarda como JPEG.
// Al volver a dibujarla se pierden los datos ocultos de la foto original
// (ubicación, modelo de cámara, fecha).
async function toAvatarJpeg(file: File): Promise<string> {
  const img = await loadImage(await readAsDataUrl(file));

  const canvas = document.createElement('canvas');
  canvas.width = SIZE;
  canvas.height = SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Tu navegador no pudo preparar la foto.');

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, SIZE, SIZE);

  const side = Math.min(img.naturalWidth, img.naturalHeight);
  const sx = (img.naturalWidth - side) / 2;
  const sy = (img.naturalHeight - side) / 2;
  ctx.drawImage(img, sx, sy, side, side, 0, 0, SIZE, SIZE);

  // Se baja la calidad hasta que pese poco.
  let dataUrl = '';
  for (const quality of [0.85, 0.75, 0.65, 0.55, 0.45, 0.35]) {
    dataUrl = canvas.toDataURL('image/jpeg', quality);
    const bytes = Math.floor(((dataUrl.length - 'data:image/jpeg;base64,'.length) * 3) / 4);
    if (bytes <= TARGET_BYTES) break;
  }
  return dataUrl;
}

export const ProfileModal: React.FC<ProfileModalProps> = ({ isOpen, onClose, currentUser, onUpdated }) => {
  const fileRef = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [soundOn, setSoundOn] = useState<boolean>(getSoundEnabled());
  const [push, setPush] = useState<PushStatus | 'loading'>('loading');
  const [pushBusy, setPushBusy] = useState(false);
  const [pushMsg, setPushMsg] = useState<string | null>(null);
  const [testBusy, setTestBusy] = useState(false);
  const [testMsg, setTestMsg] = useState<string | null>(null);

  // Aviso de prueba: se manda 10 s después para dar tiempo de cerrar la app (con la app a la vista no se muestra).
  const runPushTest = async () => {
    setTestBusy(true);
    setTestMsg(null);
    try {
      // 1) ¿Este aparato tiene avisos activados?
      const local = await currentPushEndpoint();
      if (!local) {
        setTestMsg('Este aparato NO tiene los avisos activados. Toca "Activar avisos (también con la app cerrada)".');
        return;
      }

      // 2) ¿El servidor lo tiene ligado a ESTA cuenta? Si no, se repara solo.
      let status = await api.pushStatus(local.endpoint);
      if (!status.serverReady) {
        setTestMsg('El servidor no tiene los avisos listos todavía.');
        return;
      }
      let repaired = '';
      if (status.thisDevice !== 'saved') {
        const before = status.thisDevice;
        await api.subscribePush(local.json);
        status = await api.pushStatus(local.endpoint);
        if (status.thisDevice !== 'saved') {
          setTestMsg('El servidor no pudo guardar este aparato. Toca "Desactivar avisos" y luego "Activar avisos".');
          return;
        }
        repaired =
          before === 'other_account'
            ? 'Este aparato estaba ligado a OTRA cuenta (un aparato solo avisa a la última cuenta que entró): ya lo até a esta. '
            : 'El servidor no tenía registrado este aparato (por eso no llegaban los avisos con la app cerrada): ya lo registré. ';
      }

      await api.pushTest(10);
      const n = status.devices.length;
      setTestMsg(
        `${repaired}Listo: tu cuenta tiene ${n} aparato${n === 1 ? '' : 's'} registrado${n === 1 ? '' : 's'}. Ahora CIERRA la aplicación o ponla en segundo plano: en unos 10 segundos debería llegar un aviso. Después vuelve aquí y toca "Ver resultado".`
      );
    } catch (error: any) {
      setTestMsg(error?.message || 'No se pudo enviar el aviso de prueba.');
    } finally {
      setTestBusy(false);
    }
  };

  const showPushResult = async () => {
    setTestBusy(true);
    try {
      const { result } = await api.pushTestResult();
      if (!result) {
        setTestMsg('Todavía no hay resultado: espera unos segundos y vuelve a tocar "Ver resultado" (o envía la prueba).');
      } else if (result.sent > 0 && result.failed === 0) {
        setTestMsg(
          `El servidor entregó el aviso a ${result.sent} aparato(s). Si NO apareció en tu teléfono, el problema está en el teléfono: revisa que las notificaciones del navegador estén permitidas y que la batería no esté ahorrando energía para la app (en Samsung: Ajustes > Batería > Aplicaciones en suspensión).`
        );
      } else if (result.failed > 0) {
        setTestMsg(`Falló el envío: ${result.errors.join(' · ') || 'motivo desconocido'}.`);
      } else if (result.removed > 0) {
        setTestMsg('Ese aparato ya no existía para el servicio de avisos y se quitó. Toca "Activar avisos" otra vez.');
      } else {
        setTestMsg('No había aparatos registrados. Toca "Activar avisos" otra vez.');
      }
    } catch (error: any) {
      setTestMsg(error?.message || 'No se pudo leer el resultado.');
    } finally {
      setTestBusy(false);
    }
  };
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();

  // Al abrir la ventana se revisa el estado real de los avisos de este aparato.
  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    getPushStatus().then((status) => {
      if (!cancelled) setPush(status);
    });
    return () => {
      cancelled = true;
    };
  }, [isOpen]);

  if (!isOpen || !currentUser) return null;

  const shown = preview || currentUser.avatar || '';
  const initial = currentUser.name.trim().charAt(0).toUpperCase() || '?';

  const handleClose = () => {
    setPreview(null);
    setError(null);
    setDone(null);
    onClose();
  };

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // permite elegir la misma foto otra vez
    if (!file) return;

    setError(null);
    setDone(null);

    if (!file.type.startsWith('image/')) {
      setError('Elige una imagen (JPG, PNG o WebP).');
      return;
    }
    if (file.size > MAX_INPUT_BYTES) {
      setError('Esa foto es muy grande. Elige una de menos de 15 MB.');
      return;
    }

    setBusy(true);
    try {
      const dataUrl = await toAvatarJpeg(file);
      setPreview(dataUrl);
      const user = await api.uploadAvatar(dataUrl);
      onUpdated(user);
      setDone('Tu foto se actualizó.');
    } catch (err: any) {
      setPreview(null);
      setError(err.message || 'No se pudo guardar la foto.');
    } finally {
      setBusy(false);
    }
  };

  const handleRemove = async () => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const user = await api.removeAvatar();
      setPreview(null);
      onUpdated(user);
      setDone('Quitaste tu foto.');
    } catch (err: any) {
      setError(err.message || 'No se pudo quitar la foto.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-md">
      <div className="bg-slate-900 border border-slate-800 rounded-3xl w-full max-w-sm p-6 shadow-2xl relative">
        <button
          onClick={handleClose}
          className="absolute top-4 right-4 p-2 rounded-xl text-slate-400 hover:text-slate-100 hover:bg-slate-800 transition-colors"
          aria-label="Cerrar"
        >
          <X className="w-5 h-5" />
        </button>

        <h3 className="text-lg font-bold text-slate-100">Mi perfil</h3>
        <p className="text-xs text-slate-400 mt-1">
          La verán las personas de tus canales, junto a tus mensajes.
        </p>

        <div className="flex flex-col items-center gap-4 mt-6">
          {shown ? (
            <img
              src={shown}
              alt={currentUser.name}
              className="w-32 h-32 rounded-full object-cover ring-4 ring-indigo-500/30"
            />
          ) : (
            <span className="w-32 h-32 rounded-full bg-indigo-700 text-white text-5xl font-bold flex items-center justify-center ring-4 ring-indigo-500/30">
              {initial}
            </span>
          )}

          <div className="text-center">
            <div className="text-sm font-semibold text-slate-100">{currentUser.name}</div>
            <div className="text-[11px] text-slate-400">{currentUser.email}</div>
          </div>

          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            onChange={handleFile}
            className="hidden"
          />

          <div className="flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => fileRef.current?.click()}
              className="px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 text-white text-xs font-bold shadow-md shadow-indigo-600/30 transition-colors flex items-center gap-2 cursor-pointer"
            >
              {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Camera className="w-4 h-4" />}
              <span>{currentUser.avatar ? 'Cambiar foto' : 'Subir foto'}</span>
            </button>

            {currentUser.avatar && (
              <button
                type="button"
                disabled={busy}
                onClick={handleRemove}
                className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-60 text-slate-200 text-xs font-semibold transition-colors flex items-center gap-2 cursor-pointer"
              >
                <Trash2 className="w-4 h-4" />
                <span>Quitar</span>
              </button>
            )}
          </div>

          {error && (
            <div role="alert" className="w-full p-3 rounded-xl bg-rose-950/60 border border-rose-800 text-rose-300 text-xs">
              {error}
            </div>
          )}
          {done && (
            <div role="status" className="w-full p-3 rounded-xl bg-emerald-950/50 border border-emerald-500/30 text-emerald-200 text-xs flex items-center gap-2">
              <Check className="w-4 h-4 shrink-0" />
              <span>{done}</span>
            </div>
          )}

          {/* Avisos de mensajes nuevos */}
          <div className="w-full pt-4 mt-1 border-t border-slate-800 space-y-3 text-left">
            <h4 className="text-xs font-bold text-slate-200 flex items-center gap-2">
              <Bell className="w-4 h-4 text-amber-400" />
              <span>Avisos de mensajes nuevos</span>
            </h4>

            <label className="flex items-center justify-between gap-3 text-xs text-slate-300 cursor-pointer">
              <span className="flex items-center gap-2">
                <Volume2 className="w-4 h-4 text-slate-400" />
                Sonido al llegar un mensaje
              </span>
              <input
                type="checkbox"
                checked={soundOn}
                onChange={(e) => {
                  setSoundOn(e.target.checked);
                  setSoundEnabled(e.target.checked);
                }}
              />
            </label>

            <button
              type="button"
              onClick={() => playReceiveSound(true)}
              className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold transition-colors cursor-pointer"
            >
              Probar el sonido
            </button>

            {push === 'unsupported' && (
              <p className="text-[11px] text-slate-500">
                Este navegador no permite avisos con la aplicación cerrada.
              </p>
            )}
            {push === 'denied' && (
              <p className="text-[11px] text-amber-300">
                Los avisos están bloqueados. Actívalos en los ajustes de este sitio en tu navegador.
              </p>
            )}
            {push === 'on' && (
              <div className="space-y-2">
                <p className="text-[11px] text-emerald-300 flex items-center gap-1.5">
                  <Check className="w-3.5 h-3.5" />
                  Avisos activados, también con la aplicación cerrada.
                </p>
                <button
                  type="button"
                  disabled={pushBusy}
                  onClick={async () => {
                    setPushBusy(true);
                    setPushMsg(null);
                    await disablePush();
                    setPush(await getPushStatus());
                    setPushBusy(false);
                  }}
                  className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-60 text-slate-200 text-xs font-semibold transition-colors cursor-pointer"
                >
                  Desactivar avisos
                </button>

                <div className="p-3 rounded-xl bg-slate-800/60 border border-slate-700 space-y-2">
                  <p className="text-[11px] text-slate-300 font-semibold">¿No te llegan avisos con la app cerrada?</p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={testBusy}
                      onClick={() => void runPushTest()}
                      className="px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 text-white text-xs font-semibold transition-colors cursor-pointer"
                    >
                      {testBusy ? 'Revisando…' : 'Enviar aviso de prueba'}
                    </button>
                    <button
                      type="button"
                      disabled={testBusy}
                      onClick={() => void showPushResult()}
                      className="px-3 py-2 rounded-xl bg-slate-700 hover:bg-slate-600 disabled:opacity-60 text-slate-100 text-xs font-semibold transition-colors cursor-pointer"
                    >
                      Ver resultado
                    </button>
                  </div>
                  {testMsg && (
                    <p role="status" className="text-[11px] leading-relaxed text-slate-200">
                      {testMsg}
                    </p>
                  )}
                </div>
              </div>
            )}
            {push === 'off' && (
              <button
                type="button"
                disabled={pushBusy}
                onClick={async () => {
                  setPushBusy(true);
                  setPushMsg(null);
                  const result = await enablePush();
                  setPush(await getPushStatus());
                  if (!result.ok) setPushMsg(result.message ?? 'No se pudieron activar los avisos.');
                  setPushBusy(false);
                }}
                className="px-3 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-60 text-slate-950 text-xs font-bold transition-colors cursor-pointer"
              >
                {pushBusy ? 'Activando…' : 'Activar avisos (también con la app cerrada)'}
              </button>
            )}
            {pushMsg && (
              <p role="alert" className="text-[11px] text-rose-300">
                {pushMsg}
              </p>
            )}

            <p className="text-[11px] text-slate-500 leading-relaxed">
              El aviso muestra quién escribió y el inicio del mensaje. Si el mensaje es cifrado, solo dice
              "Mensaje cifrado".
            </p>

            {/* Instalar la aplicación */}
            <div className="pt-3 mt-1 border-t border-slate-800 space-y-2">
              <h4 className="text-xs font-bold text-slate-200 flex items-center gap-2">
                <Download className="w-4 h-4 text-sky-400" />
                <span>Instalar la aplicación</span>
              </h4>
              {isInstalled ? (
                <p className="text-[11px] text-emerald-300 flex items-center gap-1.5">
                  <Check className="w-3.5 h-3.5" />
                  Ya está instalada en este aparato.
                </p>
              ) : isInstallable ? (
                <button
                  type="button"
                  onClick={() => void install()}
                  className="px-3 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold transition-colors cursor-pointer"
                >
                  Instalar la aplicación
                </button>
              ) : isIOS ? (
                <p className="text-[11px] text-slate-400 leading-relaxed">
                  En iPhone: toca el botón Compartir de Safari y elige "Añadir a pantalla de inicio".
                </p>
              ) : (
                <p className="text-[11px] text-slate-400 leading-relaxed">
                  Abre el menú del navegador (los tres puntos) y elige "Instalar aplicación". Si esa
                  opción no aparece, tu navegador aún no considera instalable esta página; si ya la
                  instalaste, ábrela desde su ícono.
                </p>
              )}
            </div>
          </div>

          <p className="text-[11px] text-slate-500 text-center leading-relaxed">
            Se recorta en cuadrado y se reduce en tu teléfono antes de subirla, y se borra la
            ubicación y los datos escondidos de la foto. Quien conozca la dirección de tu foto
            puede verla.
          </p>
        </div>
      </div>
    </div>
  );
};
