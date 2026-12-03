import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLang } from '../i18n/LanguageContext';
import type { StringKey } from '../i18n/strings';
import { setParticipants, setSanctuaryState } from '../lib/sceneBridge';
import { joinSanctuary } from '../lib/presence';
import {
  formatGathering, isLive, loadMyRegistrations, loadUpcomingGatherings, registerPaid, registerWithCode, type Gathering,
} from '../lib/gatherings';
import { buyEncounter, hasTier, loadEncounterProduct, requirePlan, showPlans, useTier } from '../lib/billing';
import { pauseAmbient, resumeAmbient, startAmbient, stopAmbient } from '../lib/ambient';
import { buildSanctuarySession } from '../data/sanctuary';
import { GuruLimitError, GuruMicError, describeError, guruConfigured, startGuru, type GuruSession, type GuruStatus } from '../lib/guru';
import { FREE_PRESET, SESSIONS } from '../data/sessions';
import {
  DURATIONS, GOALS, MUSICS, MUSIC_LABEL, VOICES,
  loadSanctuaryPrefs, saveSanctuaryPrefs,
  type GoalChoice, type SanctuaryPrefs, type VoiceChoice,
} from '../lib/prefs';

/**
 * Santuario del Éter (nivel 7). La sala 3D es la protagonista; la interfaz son
 * paneles de cristal abajo, y durante la práctica casi desaparece.
 *
 *   entrada → preparar → meditando → cierre
 *           ↘ aviso de voz → conversando con Gurú → cierre
 *           ↘ meditaciones con Gurú: biblioteca → se abren en el reproductor (Session.tsx)
 *           ↘ calendario de reuniones de conciencias
 */
type Step = 'entry' | 'setup' | 'meditating' | 'consent' | 'guru' | 'closing' | 'calendar' | 'library';

type Props = { userId: string | null; onBack: () => void; onComplete: () => void; onOpenSession: (id: string) => void };

const VOICE_LABEL: Record<VoiceChoice, StringKey> = { female: 'voiceFemale', male: 'voiceMale' };
const GOAL_LABEL: Record<GoalChoice, StringKey> = {
  calm: 'goalCalm', focus: 'goalFocus', rest: 'goalRest', connection: 'goalConnection',
};
const GURU_LABEL: Partial<Record<GuruStatus, StringKey>> = {
  connecting: 'guruConnecting', listening: 'guruListening', speaking: 'guruSpeaking', error: 'guruError',
};

export default function Sanctuary({ userId, onBack, onComplete, onOpenSession }: Props) {
  const { lang, t } = useLang();
  // Elegir voz y música es de la suscripción; sin ella suena la música predeterminada.
  const canChoose = hasTier(useTier(), 'plus');
  const [step, setStep] = useState<Step>('entry');
  const [prefs, setPrefs] = useState<SanctuaryPrefs>(loadSanctuaryPrefs);
  const [elapsed, setElapsed] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [guruStatus, setGuruStatus] = useState<GuruStatus | null>(null);
  const [guruNote, setGuruNote] = useState(false);
  const [guruLimit, setGuruLimit] = useState(false);
  const [guruMic, setGuruMic] = useState<'denied' | 'unavailable' | null>(null);
  const [guruErrorDetail, setGuruErrorDetail] = useState<string | null>(null);
  const guru = useRef<GuruSession | null>(null);
  const guruRun = useRef(0);

  // Meditación colectiva: cuántas presencias hay en el santuario en este momento.
  // La sala 3D las refleja (setParticipants) y la interfaz lo dice en una línea.
  const [presences, setPresences] = useState<number | null>(null);
  useEffect(() => joinSanctuary((count) => {
    setPresences(count);
    setParticipants(count);
  }), []);
  const presenceLine = presences === null ? null
    : presences <= 1 ? t('presenceAlone')
      : t('presenceMany').replace('{n}', String(presences));

  // Reuniones de conciencias: las próximas fechas de meditación colectiva.
  const [gatherings, setGatherings] = useState<Gathering[]>([]);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    let alive = true;
    void loadUpcomingGatherings().then((list) => { if (alive) setGatherings(list); });
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => { alive = false; window.clearInterval(id); };
  }, []);
  const upcoming = gatherings.filter((g) => g.startsAt.getTime() + g.minutes * 60_000 > now);
  const liveNow = upcoming.find((g) => isLive(g, now)) ?? null;

  // Encuentros astrales: entra quien se registró con un código de invitación o pagando el evento.
  const [registered, setRegistered] = useState<Set<string>>(new Set());
  const [openReg, setOpenReg] = useState<string | null>(null);
  const [regCode, setRegCode] = useState('');
  const [regMsg, setRegMsg] = useState<string | null>(null);
  const [regBusy, setRegBusy] = useState(false);
  const [encounterPrice, setEncounterPrice] = useState<string | null>(null);
  useEffect(() => { void loadMyRegistrations(userId).then(setRegistered); }, [userId]);
  useEffect(() => { void loadEncounterProduct().then((p) => setEncounterPrice(p?.priceString ?? null)); }, []);
  const markRegistered = (id: string) => { setRegistered((prev) => new Set(prev).add(id)); setOpenReg(null); setRegMsg(null); };

  const submitRegCode = async (g: Gathering) => {
    setRegBusy(true);
    const ok = await registerWithCode(g.id, regCode);
    setRegBusy(false);
    if (ok) markRegistered(g.id); else setRegMsg(t('encounterCodeWrong'));
  };
  const payEncounter = async (g: Gathering) => {
    setRegBusy(true);
    setRegMsg(null);
    // Si ya hay un pago confirmado sin usar (por ejemplo, de un intento anterior), se usa ese: no se cobra otra vez.
    if (await registerPaid(g.id, 1)) { setRegBusy(false); markRegistered(g.id); return; }
    const product = await loadEncounterProduct();
    if (!product) { setRegBusy(false); setRegMsg(t('plansOnlyInApp')); return; }
    const { result } = await buyEncounter(product);
    const ok = result === 'ok' ? await registerPaid(g.id) : false;
    setRegBusy(false);
    if (ok) markRegistered(g.id);
    else if (result === 'ok') setRegMsg(t('encounterPayPending'));
    else if (result === 'needs_account') setRegMsg(t('plansNeedAccount'));
    else if (result !== 'cancelled') setRegMsg(t('encounterPayError'));
  };
  /** Unirse al encuentro en curso: solo con registro; si no, lleva al calendario a registrarse. */
  const joinLive = () => {
    if (liveNow && registered.has(liveNow.id)) { setStep('setup'); return; }
    setOpenReg(liveNow?.id ?? null);
    setRegMsg(t('encounterNeedRegister'));
    setStep('calendar');
  };
  const gatheringLine = liveNow ? t('gatheringLive')
    : upcoming[0] ? t('gatheringNext').replace('{when}', formatGathering(upcoming[0], lang))
      : null;

  const update = (patch: Partial<SanctuaryPrefs>) => {
    const next = { ...prefs, ...patch };
    setPrefs(next);
    saveSanctuaryPrefs(next);
  };

  // ── Meditación ────────────────────────────────────────────────────────────
  const phases = useMemo(() => buildSanctuarySession(prefs.minutes, prefs.goal), [prefs.minutes, prefs.goal]);
  const total = prefs.minutes * 60;
  const idx = useMemo(() => {
    let acc = 0;
    for (let i = 0; i < phases.length; i++) {
      acc += phases[i].seconds;
      if (elapsed < acc) return i;
    }
    return phases.length - 1;
  }, [phases, elapsed]);

  useEffect(() => {
    if (step !== 'meditating' || !playing) return;
    const id = window.setInterval(() => setElapsed((e) => e + 1), 1000);
    return () => window.clearInterval(id);
  }, [step, playing]);

  useEffect(() => {
    if (step === 'meditating' && elapsed >= total) {
      setStep('closing');
      onComplete();
    }
  }, [step, elapsed, total, onComplete]);

  const beginMeditation = () => {
    setElapsed(0);
    setPlaying(true);
    setStep('meditating');
    startAmbient(canChoose ? prefs.music : FREE_PRESET.music); // dentro del toque: los teléfonos lo exigen para sonar
  };

  const togglePlaying = () => {
    if (playing) pauseAmbient(); else resumeAmbient();
    setPlaying(!playing);
  };

  // Durante una práctica o una conversación se oculta la navegación inferior.
  const focused = step === 'meditating' || step === 'guru';
  useEffect(() => {
    document.body.dataset.focus = focused ? '1' : '0';
    return () => { document.body.dataset.focus = '0'; };
  }, [focused]);


  // La música acompaña solo la práctica: sale con suavidad al cerrar o al irse.
  useEffect(() => {
    if (step !== 'meditating') stopAmbient(4);
  }, [step]);
  useEffect(() => () => stopAmbient(0.4), []);

  // ── La sala acompaña: Meditando en la práctica, Cierre al final, Reposo en lo demás ──
  const lastPhase = idx === phases.length - 1;
  useEffect(() => {
    if (step === 'meditating') setSanctuaryState(lastPhase ? 'closing' : 'meditating');
    else if (step === 'closing') setSanctuaryState('closing');
    else setSanctuaryState('resting');
  }, [step, lastPhase]);
  useEffect(() => () => setSanctuaryState('resting'), []);

  // ── Gurú ──────────────────────────────────────────────────────────────────
  const stopGuru = () => {
    guruRun.current += 1; // invalida cualquier conexión que siga en camino
    const session = guru.current;
    guru.current = null;
    if (session) void session.end().catch(() => undefined);
  };
  useEffect(() => stopGuru, []);

  const activateVoice = async () => {
    if (!guruConfigured) { setGuruNote(true); return; }
    setGuruMic(null);
    setGuruErrorDetail(null);
    const run = ++guruRun.current;
    setStep('guru');
    try {
      const session = await startGuru(prefs.voice, lang, (status) => {
        if (guruRun.current !== run) return;
        if (status === 'ended') { guru.current = null; setStep('closing'); return; }
        setGuruStatus(status);
      });
      if (guruRun.current !== run) { void session.end().catch(() => undefined); return; }
      guru.current = session;
    } catch (e) {
      if (guruRun.current !== run) return;
      if (e instanceof GuruLimitError) { setGuruLimit(true); setStep('consent'); return; }
      setGuruMic(e instanceof GuruMicError ? e.reason : null);
      setGuruErrorDetail(describeError(e));
      setGuruStatus('error');
    }
  };

  const endConversation = () => {
    const wasError = guruStatus === 'error';
    stopGuru();
    setGuruStatus(null);
    setStep(wasError ? 'entry' : 'closing');
  };

  const remaining = Math.max(0, total - elapsed);
  const clock = `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')}`;

  return (
    <div style={stage}>
      {/* Durante una práctica no hay navegación inferior: este botón es la salida. */}
      {focused && <button style={homeBtn} onClick={onBack} aria-label={t('home')}>← {t('home')}</button>}
      {step === 'entry' && (
        <Panel>
          <h2 style={title}>{t('sanctuaryName')}</h2>
          <p style={lead}>{t('sanctuaryWelcome')}</p>
          <p style={body}>{t('sanctuaryIntro')}</p>
          {presenceLine && <span style={{ ...note, color: 'var(--gold)', opacity: 0.85 }} role="status">{presenceLine}</span>}
          {gatheringLine && <span style={{ ...note, marginTop: 4, opacity: 0.85 }}>{gatheringLine}</span>}
          <div style={stack}>
            <button className="sc-btn" onClick={() => (liveNow ? joinLive() : setStep('setup'))}>{liveNow ? t('gatheringJoin') : t('enterMeditation')}</button>
            <button className="sc-btn" onClick={() => setStep('library')}>{t('guruSessions')}</button>
            <button className="sc-btn" onClick={() => requirePlan('guru', () => { setGuruNote(false); setGuruLimit(false); setStep('consent'); })}>{t('talkToGuru')}</button>
            <button className="sc-btn" onClick={() => setStep('calendar')}>{t('gatherings')}</button>
          </div>
        </Panel>
      )}

      {step === 'setup' && (
        <Panel>
          <h2 style={title}>{t('enterMeditation')}</h2>
          <Row label={t('duration')}>
            {DURATIONS.map((m) => (
              <Chip key={m} on={prefs.minutes === m} onClick={() => update({ minutes: m })}>{m} min</Chip>
            ))}
          </Row>
          {canChoose ? (<>
          <Row label={t('voice')}>
            {VOICES.map((v) => (
              <Chip key={v} on={prefs.voice === v} onClick={() => update({ voice: v })}>{t(VOICE_LABEL[v])}</Chip>
            ))}
          </Row>
          <Row label={t('music')}>
            {MUSICS.map((m) => (
              <Chip key={m} on={prefs.music === m} onClick={() => update({ music: m })}>{t(MUSIC_LABEL[m])}</Chip>
            ))}
          </Row>
          </>) : (
            <button type="button" style={{ ...quiet, marginTop: 10 }} onClick={() => showPlans('plus')}>{t('freePresetNote')} · {t('seePlans')}</button>
          )}
          <Row label={t('goal')}>
            {GOALS.map((g) => (
              <Chip key={g} on={prefs.goal === g} onClick={() => update({ goal: g })}>{t(GOAL_LABEL[g])}</Chip>
            ))}
          </Row>
          <button className="sc-btn" style={{ marginTop: 18 }} onClick={beginMeditation}>{t('beginMeditation')}</button>
          <button style={quiet} onClick={() => setStep('entry')}>{t('back')}</button>
        </Panel>
      )}

      {step === 'meditating' && (
        <Panel soft>
          <p style={phaseText}>{lang === 'es' ? phases[idx]?.es : phases[idx]?.en}</p>
          <div style={{ display: 'flex', gap: 7, justifyContent: 'center', marginTop: 14 }}>
            {phases.map((_, i) => (
              <span key={i} style={{ ...dot, background: i <= idx ? 'var(--gold)' : 'rgba(255,255,255,0.22)' }} />
            ))}
          </div>
          <span style={{ ...note, marginTop: 10 }}>
            {clock}{presences !== null && presences > 1 ? ` · ${t('presenceMany').replace('{n}', String(presences))}` : ''}
          </span>
          <div style={{ display: 'flex', gap: 18, justifyContent: 'center', alignItems: 'center', marginTop: 10 }}>
            <button className="sc-btn" style={{ padding: '9px 22px', fontSize: 13 }} onClick={togglePlaying}>
              {playing ? t('pause') : t('play')}
            </button>
            <button style={{ ...quiet, marginTop: 0 }} onClick={() => setStep('closing')}>{t('leaveGently')}</button>
          </div>
        </Panel>
      )}

      {step === 'consent' && (
        <Panel>
          <h2 style={title}>{t('talkToGuru')}</h2>
          <p style={lead}>{t('guruGreeting')}</p>
          <p style={body}>{t('guruConsent')}</p>
          <div style={stack}>
            <button className="sc-btn" onClick={activateVoice}>{t('activateVoice')}</button>
          </div>
          {guruNote && <span style={note}>{t('guruNotReady')}</span>}
          {guruLimit && <p style={{ ...body, opacity: 0.95 }} role="status">{t('guruNoMinutes')}</p>}
          <button style={quiet} onClick={() => setStep('entry')}>{t('notNow')}</button>
        </Panel>
      )}

      {step === 'guru' && (
        <Panel soft>
          <div className="sc-guru-orb" data-speaking={guruStatus === 'speaking'} style={orb} aria-hidden />
          <p style={{ ...lead, marginTop: 14 }} role="status">
            {t(GURU_LABEL[guruStatus ?? 'connecting'] ?? 'guruConnecting')}
          </p>
          {guruStatus === 'error' && guruMic && (
            <p style={{ ...body, opacity: 0.95 }} role="alert">{t(guruMic === 'denied' ? 'guruMicDenied' : 'guruMicUnavailable')}</p>
          )}
          {guruStatus === 'error' && guruErrorDetail && (
            <p style={{ ...body, fontSize: 11, opacity: 0.55 }}>{guruErrorDetail}</p>
          )}
          <button className="sc-btn" style={{ padding: '9px 22px', fontSize: 13, marginTop: 6 }} onClick={endConversation}>
            {guruStatus === 'error' ? t('back') : t('endConversation')}
          </button>
        </Panel>
      )}

      {step === 'library' && (
        <Panel>
          <h2 style={title}>{t('guruSessions')}</h2>
          <p style={body}>{t('guruSessionsIntro')}</p>
          <ul style={dateList}>
            {SESSIONS.filter((s) => s.shelf === 'guru').map((s) => (
              <li key={s.id} style={{ ...dateItem, padding: 0 }}>
                <button type="button" style={sessionBtn} onClick={() => onOpenSession(s.id)}>
                  <span style={dateWhen}>{s.title[lang]}</span>
                  <span style={dateMeta}>{s.about[lang]}</span>
                </button>
              </li>
            ))}
          </ul>
          <span style={note}>{t('needsInternet')}</span>
          <button style={quiet} onClick={() => setStep('entry')}>{t('back')}</button>
        </Panel>
      )}

      {step === 'calendar' && (
        <Panel>
          <h2 style={title}>{t('gatherings')}</h2>
          <p style={body}>{t('gatheringsIntro')}</p>
          {upcoming.length === 0 && <p style={lead}>{t('gatheringsEmpty')}</p>}
          {upcoming.length > 0 && (
            <ul style={dateList}>
              {upcoming.map((g) => {
                const live = isLive(g, now);
                return (
                  <li key={g.id} style={{ ...dateItem, borderColor: live ? 'var(--gold)' : 'var(--panel-border)' }}>
                    <span style={dateWhen}>{formatGathering(g, lang)}</span>
                    <span style={dateMeta}>
                      {lang === 'es' ? g.titleEs : g.titleEn} · {g.minutes} min
                    </span>
                    {live && <span style={{ ...dateMeta, color: 'var(--gold)', opacity: 1 }} role="status">{t('gatheringLive')}</span>}
                    {registered.has(g.id) ? (
                      <span style={{ ...dateMeta, color: 'var(--gold)', opacity: 1 }}>{t('encounterRegistered')}</span>
                    ) : !userId ? (
                      <span style={dateMeta}>{t('encounterNeedAccount')}</span>
                    ) : openReg === g.id ? (
                      <div style={regBox}>
                        <button className="sc-btn" style={{ padding: '9px 16px', fontSize: 13 }} disabled={regBusy} onClick={() => payEncounter(g)}>
                          {encounterPrice ? `${t('encounterPay')} · ${encounterPrice}` : t('encounterPay')}
                        </button>
                        <span style={dateMeta}>{t('encounterHaveCode')}</span>
                        <div style={{ display: 'flex', gap: 6, justifyContent: 'center' }}>
                          <input
                            value={regCode}
                            onChange={(e) => setRegCode(e.target.value.toUpperCase())}
                            placeholder={t('encounterCode')}
                            aria-label={t('encounterCode')}
                            autoCapitalize="characters" autoCorrect="off" spellCheck={false} maxLength={40}
                            style={codeInput}
                          />
                          <button type="button" className="sc-chip" disabled={regBusy || regCode.trim().length < 4} onClick={() => submitRegCode(g)}>
                            {t('encounterUseCode')}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button type="button" className="sc-chip" style={{ alignSelf: 'center', marginTop: 6 }}
                        onClick={() => { setOpenReg(g.id); setRegCode(''); setRegMsg(null); }}>
                        {t('encounterRegister')}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {liveNow && (
            <div style={stack}>
              <button className="sc-btn" onClick={joinLive}>{t('gatheringJoin')}</button>
            </div>
          )}
          {regMsg && <p style={{ ...body, opacity: 0.95 }} role="status">{regMsg}</p>}
          {upcoming.length > 0 && <span style={note}>{t('gatheringLocalTime')}</span>}
          <button style={quiet} onClick={() => setStep('entry')}>{t('back')}</button>
        </Panel>
      )}

      {step === 'closing' && (
        <Panel>
          <p style={lead}>{t('sanctuaryClosing')}</p>
          <div style={stack}>
            <button className="sc-btn" onClick={() => setStep('entry')}>{t('sanctuaryName')}</button>
          </div>
          <button style={quiet} onClick={onBack}>{t('back')}</button>
        </Panel>
      )}
    </div>
  );
}

function Panel({ children, soft = false }: { children: ReactNode; soft?: boolean }) {
  return (
    <div className="sc-panel sc-rise" style={{ ...panel, background: soft ? 'rgba(18, 12, 51, 0.38)' : 'rgba(18, 12, 51, 0.62)' }}>
      {children}
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div style={{ width: '100%', marginTop: 12 }}>
      <div style={rowLabel}>{label}</div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 7, justifyContent: 'center' }}>{children}</div>
    </div>
  );
}

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" className="sc-chip" aria-pressed={on} onClick={onClick}>{children}</button>
  );
}

// La escena queda libre para tocarse; solo los paneles reciben toques.
const stage: React.CSSProperties = {
  position: 'absolute',
  inset: 0,
  display: 'flex',
  flexDirection: 'column',
  justifyContent: 'flex-end',
  alignItems: 'center',
  padding: 'calc(var(--safe-top) + 16px) 16px calc(var(--safe-bottom) + 18px + var(--tabbar))',
  pointerEvents: 'none',
};
const panel: React.CSSProperties = {
  pointerEvents: 'auto',
  width: '100%',
  maxWidth: 420,
  maxHeight: '78%',
  overflowY: 'auto',
  padding: '20px 20px 16px',
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  textAlign: 'center',
  boxShadow: '0 0 40px rgba(154, 111, 240, 0.25)',
};
const title: React.CSSProperties = { color: 'var(--gold)', fontSize: 17, letterSpacing: '0.14em', margin: 0, textTransform: 'uppercase' };
const lead: React.CSSProperties = { fontSize: 14.5, lineHeight: 1.6, margin: '12px 0 0', whiteSpace: 'pre-line' };
const body: React.CSSProperties = { fontSize: 12.5, lineHeight: 1.6, opacity: 0.8, margin: '8px 0 0' };
const stack: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 10, marginTop: 18, width: '100%', maxWidth: 280 };
const quiet: React.CSSProperties = {
  background: 'none', border: 'none', color: 'var(--ink)', opacity: 0.7, fontSize: 12.5,
  letterSpacing: '0.08em', marginTop: 14, padding: '6px 10px',
};
const note: React.CSSProperties = { display: 'block', fontSize: 10.5, letterSpacing: '0.08em', opacity: 0.6, marginTop: 10 };
const rowLabel: React.CSSProperties = { fontSize: 10.5, letterSpacing: '0.16em', textTransform: 'uppercase', opacity: 0.65, marginBottom: 7 };
const dateList: React.CSSProperties = { listStyle: 'none', padding: 0, margin: '14px 0 0', width: '100%', display: 'flex', flexDirection: 'column', gap: 8 };
const dateItem: React.CSSProperties = {
  display: 'flex', flexDirection: 'column', gap: 3, padding: '11px 14px', borderRadius: 14,
  border: '1px solid var(--panel-border)', background: 'rgba(18, 12, 51, 0.45)',
};
const sessionBtn: React.CSSProperties = {
  display: 'flex', flexDirection: 'column', gap: 3, width: '100%', padding: '11px 14px',
  background: 'none', border: 'none', color: 'var(--ink)', textAlign: 'center', borderRadius: 14,
};
const dateWhen: React.CSSProperties = { fontSize: 14, lineHeight: 1.4 };
const dateMeta: React.CSSProperties = { fontSize: 11.5, letterSpacing: '0.04em', opacity: 0.7 };
const phaseText: React.CSSProperties = { fontSize: 17, lineHeight: 1.6, margin: 0, minHeight: 54 };
const dot: React.CSSProperties = { width: 7, height: 7, borderRadius: '50%', transition: 'background .6s ease' };
const orb: React.CSSProperties = {
  width: 64, height: 64, borderRadius: '50%',
  background: 'radial-gradient(circle at 50% 40%, #ffffff 0%, #bfeaf4 35%, #9a6ff0 100%)',
  boxShadow: '0 0 40px 6px rgba(191, 234, 244, 0.45)',
};

const homeBtn: React.CSSProperties = {
  pointerEvents: 'auto', // el escenario deja pasar los toques; este botón sí los recibe
  position: 'fixed',
  top: 'calc(var(--safe-top) + 16px)',
  left: 16,
  zIndex: 5,
  padding: '9px 16px',
  borderRadius: 999,
  border: '1px solid var(--panel-border)',
  background: 'rgba(18,12,51,0.6)',
  color: 'var(--gold)',
  fontSize: 14,
  letterSpacing: '0.04em',
};
const regBox: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8, alignItems: 'center' };
const codeInput: React.CSSProperties = {
  width: 150, padding: '8px 12px', borderRadius: 999, border: '1px solid var(--panel-border)',
  background: 'rgba(7, 10, 30, 0.6)', color: 'var(--ink)', fontSize: 13, letterSpacing: '0.08em', textAlign: 'center',
};
