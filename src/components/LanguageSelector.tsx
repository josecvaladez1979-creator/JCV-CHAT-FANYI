import React, { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { SUPPORTED_LANGUAGES, LanguageCode } from '../types';

interface LanguageSelectorProps {
  selectedLanguage: LanguageCode;
  onLanguageChange: (lang: LanguageCode) => void;
}

// Idioma en el que lees. Vive junto a los botones de llamada, en la barra del canal.
export const LanguageSelector: React.FC<LanguageSelectorProps> = ({
  selectedLanguage,
  onLanguageChange,
}) => {
  const [open, setOpen] = useState(false);
  const current =
    SUPPORTED_LANGUAGES.find((l) => l.code === selectedLanguage) || SUPPORTED_LANGUAGES[0];

  return (
    <div className="relative shrink-0">
      <button
        onClick={() => setOpen(!open)}
        className="flex items-center gap-1 px-2 py-2 sm:py-1.5 rounded-xl text-xs font-medium bg-slate-800/80 hover:bg-slate-800 text-slate-200 border border-slate-700/80 transition-colors cursor-pointer shadow-sm"
        title="Idioma en el que lees"
        aria-label="Idioma en el que lees"
      >
        <span className="text-sm leading-none">{current.flag}</span>
        <ChevronDown className="w-3 h-3 text-slate-400" />
      </button>

      {open && (
        <div className="absolute right-0 mt-2 w-52 rounded-2xl bg-slate-900 border border-slate-800 shadow-2xl py-1.5 z-50 max-h-72 overflow-y-auto">
          <div className="px-3 py-1 text-[10px] font-bold uppercase text-slate-400 border-b border-slate-800">
            Idioma en el que lees
          </div>
          {SUPPORTED_LANGUAGES.map((lang) => (
            <button
              key={lang.code}
              onClick={() => {
                onLanguageChange(lang.code);
                setOpen(false);
              }}
              className={`w-full flex items-center justify-between px-3 py-1.5 text-xs text-left transition-colors ${
                selectedLanguage === lang.code
                  ? 'bg-indigo-600/20 text-indigo-300 font-semibold'
                  : 'text-slate-300 hover:bg-slate-800'
              }`}
            >
              <div className="flex items-center gap-2">
                <span className="text-sm">{lang.flag}</span>
                <span>{lang.name}</span>
              </div>
              <span className="text-[10px] text-slate-500">{lang.code.toUpperCase()}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
