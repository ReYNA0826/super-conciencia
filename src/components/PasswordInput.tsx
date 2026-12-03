import { useState } from 'react';
import { useLang } from '../i18n/LanguageContext';

type Props = Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type' | 'style'> & {
  style?: React.CSSProperties;
};

/**
 * Campo de contraseña con "ojito" para mostrar u ocultar lo que se escribe.
 * Empieza siempre oculto; quien lo usa puede pasar una `key` para volver a ocultarlo.
 */
export default function PasswordInput({ style, ...rest }: Props) {
  const { t } = useLang();
  const [visible, setVisible] = useState(false);
  const label = t(visible ? 'hidePassword' : 'showPassword');

  return (
    <div style={{ position: 'relative', width: '100%' }}>
      <input
        {...rest}
        type={visible ? 'text' : 'password'}
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        style={{ ...style, width: '100%', boxSizing: 'border-box', paddingRight: 52 }}
      />
      <button
        type="button"
        aria-label={label}
        title={label}
        aria-pressed={visible}
        onClick={() => setVisible((v) => !v)}
        style={eyeBtn}
      >
        {visible ? <EyeOff /> : <Eye />}
      </button>
    </div>
  );
}

const eyeBtn: React.CSSProperties = {
  position: 'absolute',
  top: '50%',
  right: 2,
  transform: 'translateY(-50%)',
  width: 44,
  height: 44,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  background: 'none',
  border: 'none',
  padding: 0,
  color: 'var(--gold)',
  opacity: 0.85,
  cursor: 'pointer',
};

function Eye() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

function EyeOff() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 3l18 18" />
      <path d="M10.6 5.1A10.4 10.4 0 0 1 12 5c6.4 0 10 7 10 7a17.6 17.6 0 0 1-3.2 4.1" />
      <path d="M6.6 6.6C3.9 8.4 2 12 2 12s3.6 7 10 7a9.8 9.8 0 0 0 5.4-1.6" />
      <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
    </svg>
  );
}
