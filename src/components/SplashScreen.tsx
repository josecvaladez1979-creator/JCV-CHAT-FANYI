import React, { useEffect, useState } from 'react';

// Pantalla de bienvenida: la imagen de marca COMPLETA (con sus bordes de neón) unos segundos, UNA vez por visita
// (si recargas la página dentro de la misma visita ya no se repite). Tocarla la cierra.
const SPLASH_KEY = 'jcv_splash_seen';
const SHOW_MS = 2200;
const FADE_MS = 500;

type Phase = 'show' | 'fade' | 'gone';

function alreadySeen(): boolean {
  try {
    return sessionStorage.getItem(SPLASH_KEY) !== null;
  } catch {
    return false; // si el navegador bloquea el almacenamiento, se muestra igual
  }
}

export const SplashScreen: React.FC = () => {
  const [phase, setPhase] = useState<Phase>(() => (alreadySeen() ? 'gone' : 'show'));
  const [entered, setEntered] = useState(false);

  useEffect(() => {
    if (phase !== 'show') return;

    try {
      sessionStorage.setItem(SPLASH_KEY, '1');
    } catch {
      // sin almacenamiento: no pasa nada
    }

    const enter = requestAnimationFrame(() => setEntered(true));
    const toFade = setTimeout(() => setPhase('fade'), SHOW_MS);
    const toGone = setTimeout(() => setPhase('gone'), SHOW_MS + FADE_MS);

    return () => {
      cancelAnimationFrame(enter);
      clearTimeout(toFade);
      clearTimeout(toGone);
    };
  }, []);

  // Al tocarla se desvanece de inmediato.
  useEffect(() => {
    if (phase !== 'fade') return;
    const done = setTimeout(() => setPhase('gone'), FADE_MS);
    return () => clearTimeout(done);
  }, [phase]);

  if (phase === 'gone') return null;

  return (
    <div
      role="status"
      aria-label="Cargando JCV CHATFĀNYÌ"
      onClick={() => setPhase('fade')}
      className={`fixed inset-0 z-[100] flex flex-col items-center justify-center bg-black transition-opacity duration-500 ${
        phase === 'fade' ? 'opacity-0 pointer-events-none' : 'opacity-100'
      }`}
    >
      {/* object-contain: se ve TODA la imagen, así los bordes de neón nunca se recortan */}
      <img
        src="/splash.jpg"
        alt="JCV CHATFĀNYÌ"
        draggable={false}
        className={`h-full w-full object-contain select-none transition-all duration-700 ease-out ${
          entered ? 'opacity-100 scale-100' : 'opacity-0 scale-[1.02]'
        }`}
      />
    </div>
  );
};
