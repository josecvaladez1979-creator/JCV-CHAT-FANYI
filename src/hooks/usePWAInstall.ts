import { useSyncExternalStore } from 'react';
import { getInstallState, promptInstall, subscribeInstall } from '../utils/installPrompt';

// Misma forma de siempre (isInstallable, isInstalled, isIOS, install), pero ahora todos los
// componentes leen un solo estado compartido que se captura desde que carga la aplicación.
export function usePWAInstall() {
  const state = useSyncExternalStore(subscribeInstall, getInstallState, getInstallState);

  return {
    isInstallable: state.deferred !== null,
    isInstalled: state.installed,
    isIOS: state.ios,
    install: promptInstall,
  };
}
