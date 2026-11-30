import React from 'react';
import {
  AlertCircle,
  ArrowRight,
  AudioWaveform,
  CheckCircle2,
  CircleHelp,
  Languages,
  Mic,
  MicOff,
  Play,
  Sparkles,
  Square,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  DEMO_VOICE_SHORTCUTS,
  getLanguageConfig,
  LANGS,
  Language,
  VoiceDemoShortcut,
  VoiceState,
} from '../types/transit';

interface AcousticCommandDeckProps {
  language: Language;
  onChangeLanguage: (lang: Language) => void;
  voiceState: VoiceState;
  listening: boolean;
  speaking: boolean;
  voiceEnabled: boolean;
  onToggleVoiceEnabled: () => void;
  speechRate: number;
  onToggleSpeechRate: () => void;
  statusText: string;
  origin: string;
  destination: string;
  hasRouteLoaded: boolean;
  recoveryMode: boolean;
  spokenScript: string;
  speechProgressIndex: number;
  transcript: string;
  confirmText: string;
  pendingConfirm: 'plan' | 'recovery' | null;
  onConfirmPending: () => void;
  hindiChoicePrompt?: { heardLabel: string; rrLabel: string } | null;
  onChooseHeardStop?: () => void;
  onSwitchToRrNagar?: () => void;
  error: string;
  voiceBackendNote: string;
  onRetrySpeech?: () => void;
  onMicClick: () => void;
  onRepeatDestinationMic?: () => void;
  onSpeakGuide: () => void;
  onStopSpeaking: () => void;
  onRunShortcut: (shortcut: VoiceDemoShortcut) => void;
}

export const AcousticCommandDeck: React.FC<AcousticCommandDeckProps> = ({
  language,
  onChangeLanguage,
  voiceState,
  listening,
  speaking,
  voiceEnabled,
  onToggleVoiceEnabled,
  speechRate,
  onToggleSpeechRate,
  statusText,
  origin,
  destination,
  hasRouteLoaded,
  recoveryMode,
  spokenScript,
  speechProgressIndex,
  transcript,
  confirmText,
  pendingConfirm,
  onConfirmPending,
  hindiChoicePrompt,
  onChooseHeardStop,
  onSwitchToRrNagar,
  error,
  voiceBackendNote,
  onRetrySpeech,
  onMicClick,
  onRepeatDestinationMic,
  onSpeakGuide,
  onStopSpeaking,
  onRunShortcut,
}) => {
  const strings = getLanguageConfig(language);
  const wordsArray = spokenScript ? spokenScript.split(/\s+/).filter(Boolean) : [];

  const statusColor = listening
    ? '#E05A2B'
    : speaking
      ? '#2DD4BF'
      : '#10B981';

  return (
    <section className="obsidian-deck" aria-label="Voice command center">
      <div className="deck-inner">
        {/* Top Hardware Status & Language Bar */}
        <div className="deck-topbar">
          <div className="deck-status">
            <span className="deck-pulse-dot">
              <span
                className="deck-pulse-dot-ping animate-ping-dot"
                style={{ backgroundColor: statusColor }}
              />
              <span
                className="deck-pulse-dot-core"
                style={{ backgroundColor: statusColor }}
              />
            </span>
            <span className="deck-status-text">
              {listening
                ? strings.listening
                : voiceState === 'parsing'
                  ? strings.voiceParsing
                  : speaking
                    ? strings.voiceSpeaking
                    : statusText || strings.voiceReady}
            </span>
          </div>

          <div className="deck-lang-bar">
            <span className="deck-talkin-label">
              <Languages size={12} color="#E05A2B" />
              TALK IN
            </span>
            <div className="deck-lang-pills" role="group" aria-label="Choose voice input language">
              {LANGS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onChangeLanguage(item.id)}
                  className={language === item.id ? 'deck-lang-btn active' : 'deck-lang-btn'}
                  aria-pressed={language === item.id}
                >
                  {item.native}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Main Interactive Voice Stage */}
        <div className="deck-stage">
          <div className="deck-copy-col">
            <div className="deck-nlu-tag">
              <AudioWaveform size={13} />
              <span>WEB SPEECH ({language}) · EN / HI / KN</span>
            </div>

            <h2 className="deck-title">
              {listening ? strings.listening : strings.voiceHeader}
            </h2>

            {!listening && voiceState !== 'parsing' && !speaking && (
              <p className="deck-sub">{strings.voiceSubheader}</p>
            )}

            {listening && (
              <div className="deck-stream-box">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                  <span className="font-mono-code" style={{ fontSize: 10, fontWeight: 700, color: '#E05A2B' }}>
                    MICROPHONE ACTIVE ({language})
                  </span>
                  <div className="eq-bars" aria-hidden="true">
                    {[0.4, 0.9, 0.6, 1, 0.7, 0.35, 0.85, 0.95, 0.5, 0.8, 0.6, 0.4].map((h, idx) => (
                      <span
                        key={idx}
                        className="eq-bar animate-eq-bar"
                        style={{
                          height: `${Math.round(h * 16)}px`,
                          animationDuration: `${0.42 + (idx % 4) * 0.12}s`,
                        }}
                      />
                    ))}
                  </div>
                </div>
                <p style={{ margin: '6px 0 0', fontSize: 13, color: '#FFFFFF' }}>
                  {strings.ask}
                </p>
              </div>
            )}

            {voiceState === 'parsing' && !listening && (
              <div className="deck-parsed-box">
                <div className="font-mono-code" style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 10, fontWeight: 700, color: '#2DD4BF' }}>
                  <Sparkles size={13} />
                  <span>{recoveryMode ? 'RECOVERY STOP QUERY' : 'EXTRACTED STOP QUERY'}</span>
                </div>
                <div style={{ marginTop: 7, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, fontSize: 12 }}>
                  <span style={{ borderRadius: 7, background: 'rgba(255,255,255,0.1)', padding: '3px 9px', color: '#FFF' }}>
                    {origin || '…'}
                  </span>
                  <ArrowRight size={13} color="rgba(255,255,255,0.55)" />
                  <span style={{ borderRadius: 7, background: 'rgba(255,255,255,0.1)', padding: '3px 9px', color: '#FFF' }}>
                    {destination || '…'}
                  </span>
                  {hasRouteLoaded && (
                    <span className="font-mono-code" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, borderRadius: 7, background: 'rgba(45,212,191,0.18)', padding: '3px 8px', fontSize: 10.5, color: '#2DD4BF' }}>
                      <CheckCircle2 size={12} /> GTFS Matched
                    </span>
                  )}
                </div>
              </div>
            )}

            {speaking && wordsArray.length > 0 && (
              <div className="deck-speaking-box">
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8, borderBottom: '1px solid rgba(255,255,255,0.1)', paddingBottom: 7 }}>
                  <span className="font-mono-code" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 10, fontWeight: 700, color: '#2DD4BF' }}>
                    <Volume2 size={13} />
                    SPOKEN GUIDANCE ({language.toUpperCase()})
                  </span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <button
                      type="button"
                      onClick={onToggleSpeechRate}
                      className="font-mono-code"
                      style={{
                        border: 0,
                        borderRadius: 6,
                        background: 'rgba(255,255,255,0.12)',
                        color: '#FFF',
                        padding: '3px 8px',
                        fontSize: 10,
                        cursor: 'pointer',
                      }}
                    >
                      {speechRate < 0.9 ? '0.85x Slow' : '0.94x Clear'}
                    </button>
                    <button
                      type="button"
                      onClick={onStopSpeaking}
                      className="font-mono-code"
                      style={{
                        border: 0,
                        borderRadius: 6,
                        background: '#E05A2B',
                        color: '#FFF',
                        padding: '3px 8px',
                        fontSize: 10,
                        fontWeight: 700,
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                        cursor: 'pointer',
                      }}
                    >
                      <Square size={9} fill="currentColor" /> Stop
                    </button>
                  </div>
                </div>
                <p style={{ margin: '8px 0 0', fontSize: 12.5, lineHeight: 1.55 }}>
                  {wordsArray.map((word, idx) => {
                    const isCurrent = idx === speechProgressIndex;
                    const isSpoken = idx < speechProgressIndex;
                    return (
                      <span
                        key={`${word}-${idx}`}
                        style={{
                          display: 'inline-block',
                          borderRadius: 4,
                          padding: '0 2px',
                          background: isCurrent ? '#E05A2B' : 'transparent',
                          color: isCurrent || isSpoken ? '#FFFFFF' : 'rgba(255,255,255,0.62)',
                          fontWeight: isCurrent ? 700 : 400,
                        }}
                      >
                        {word}{' '}
                      </span>
                    );
                  })}
                </p>
              </div>
            )}
          </div>

          {/* Right Hardware Microphone Orb + Voice Toggles */}
          <div className="deck-orb-col">
            <div className="mic-orb-wrap">
              <span
                className="mic-orb-halo animate-pulse-ring"
                style={{
                  backgroundColor: listening
                    ? '#E05A2B'
                    : speaking
                      ? '#2DD4BF'
                      : 'rgba(224, 90, 43, 0.45)',
                }}
              />
              <button
                type="button"
                className={`mic-button mic-orb-btn ${listening ? 'active listening' : speaking ? 'speaking' : ''}`}
                onClick={onMicClick}
                aria-label={listening ? 'Stop listening' : 'Start voice input'}
              >
                {listening ? <MicOff size={24} /> : <Mic size={24} />}
                <span className="mic-orb-label">
                  {listening ? 'STOP' : speaking ? 'MUTE' : 'SPEAK'}
                </span>
              </button>
            </div>

            <div className="deck-audio-controls">
              <button
                type="button"
                onClick={speaking ? onStopSpeaking : onSpeakGuide}
                className="deck-hear-btn"
              >
                <Play size={11} fill="currentColor" color="#2DD4BF" />
                <span>{speaking ? strings.stopAudioBtn : strings.speakInstructionsBtn}</span>
              </button>

              <button
                type="button"
                onClick={onToggleVoiceEnabled}
                aria-label={voiceEnabled ? 'Mute voice output' : 'Enable voice output'}
                title={voiceEnabled ? 'Voice on' : 'Voice off'}
                className="deck-mute-btn sound-toggle"
                style={{
                  border: voiceEnabled
                    ? '1px solid rgba(45, 212, 191, 0.45)'
                    : '1px solid rgba(255, 255, 255, 0.14)',
                  background: voiceEnabled
                    ? 'rgba(45, 212, 191, 0.16)'
                    : 'rgba(255, 255, 255, 0.06)',
                  color: voiceEnabled ? '#2DD4BF' : 'rgba(255, 255, 255, 0.5)',
                }}
              >
                {voiceEnabled ? <Volume2 size={15} /> : <VolumeX size={15} />}
              </button>
            </div>
          </div>
        </div>

        {/* Live Transcript, Low-Confidence Confirmation & Voice Errors */}
        {(transcript || confirmText || voiceBackendNote || error) && (
          <div className="deck-feedback-strip">
            {transcript && (
              <div className="transcript deck-transcript-box">
                <span className="deck-transcript-label">YOU SAID</span>
                <p className="deck-transcript-text">“{transcript}”</p>
              </div>
            )}

            {confirmText && (
              <div className="notice-box deck-confirm-box">
                <CircleHelp size={16} color="#FBBF24" />
                <span style={{ flex: 1 }}>{confirmText}</span>
                {hindiChoicePrompt && onChooseHeardStop && onSwitchToRrNagar && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginLeft: 'auto' }}>
                    <button
                      type="button"
                      onClick={onChooseHeardStop}
                      className="deck-confirm-btn"
                      style={{ background: 'rgba(255,255,255,0.16)', border: '1px solid rgba(255,255,255,0.28)' }}
                    >
                      {hindiChoicePrompt.heardLabel}
                    </button>
                    <button
                      type="button"
                      onClick={onSwitchToRrNagar}
                      className="deck-confirm-btn"
                    >
                      {hindiChoicePrompt.rrLabel}
                    </button>
                    {onRepeatDestinationMic && origin.trim() && (
                      <button
                        type="button"
                        onClick={onRepeatDestinationMic}
                        className="deck-confirm-btn"
                        style={{ background: 'rgba(15,118,110,0.45)', border: '1px solid rgba(45,212,191,0.4)' }}
                      >
                        {language === 'hi-IN' ? 'केवल मंज़िल फिर बोलें' : 'Repeat destination'}
                      </button>
                    )}
                  </div>
                )}
                {pendingConfirm && !hindiChoicePrompt && (
                  <button
                    type="button"
                    onClick={onConfirmPending}
                    className="deck-confirm-btn"
                  >
                    {pendingConfirm === 'recovery' ? 'Yes, find recovery' : 'Yes, find route'}
                  </button>
                )}
              </div>
            )}

            {voiceBackendNote && (
              <div className="deck-confirm-box">
                <Volume2 size={15} color="#2DD4BF" />
                <span style={{ flex: 1 }}>{voiceBackendNote}</span>
                {onRetrySpeech && (
                  <button
                    type="button"
                    onClick={onRetrySpeech}
                    className="deck-confirm-btn"
                    style={{ background: '#0F766E' }}
                  >
                    {language === 'kn-IN' ? 'ಮತ್ತೆ ಪ್ರಯತ್ನಿಸಿ' : 'Retry voice'}
                  </button>
                )}
              </div>
            )}

            {error && (
              <div className="error-box" style={{
                borderRadius: 11,
                border: '1px solid rgba(248, 113, 113, 0.4)',
                background: 'rgba(220, 38, 38, 0.2)',
                color: '#FECACA',
                padding: '9px 12px',
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                fontSize: 12,
              }}>
                <AlertCircle size={15} />
                <span style={{ flex: 1 }}>{error}</span>
                {onRepeatDestinationMic && origin.trim() && (
                  <button
                    type="button"
                    onClick={onRepeatDestinationMic}
                    className="deck-confirm-btn"
                    style={{ background: '#0F766E', flexShrink: 0 }}
                  >
                    {language === 'hi-IN' ? 'मंज़िल फिर बोलें' : 'Repeat destination'}
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* Optional Demo Utterance Shortcuts (Clearly Labeled — Runs Real Backend Pipeline) */}
        <div className="deck-shortcuts-wrap">
          <div className="deck-shortcuts-head">
            <span className="font-mono-code" style={{ fontSize: 10, fontWeight: 700, letterSpacing: '0.06em', color: 'rgba(255,255,255,0.56)', textTransform: 'uppercase' }}>
              OPTIONAL QUICK TEST PHRASES (RUNS LIVE SEARCH)
            </span>
            <span className="font-mono-code" style={{ fontSize: 10, color: '#2DD4BF' }}>
              Mic button uses real SpeechRecognition
            </span>
          </div>
          <div className="deck-shortcuts-grid">
            {DEMO_VOICE_SHORTCUTS.map((sc) => (
              <button
                key={sc.id}
                type="button"
                onClick={() => onRunShortcut(sc)}
                className={
                  sc.category === 'recovery' ? 'deck-shortcut-btn recovery' : 'deck-shortcut-btn'
                }
              >
                <span
                  style={{
                    marginTop: 2,
                    width: 22,
                    height: 22,
                    borderRadius: 7,
                    display: 'grid',
                    placeItems: 'center',
                    flexShrink: 0,
                    background: sc.category === 'recovery' ? 'rgba(251,191,36,0.2)' : 'rgba(224,90,43,0.22)',
                    color: sc.category === 'recovery' ? '#FBBF24' : '#E05A2B',
                  }}
                >
                  <Mic size={12} />
                </span>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontSize: 12, fontWeight: 600, color: '#FFFFFF', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    “{sc.text[language]}”
                  </div>
                  <div className="font-mono-code" style={{ marginTop: 2, fontSize: 10, color: 'rgba(255,255,255,0.55)' }}>
                    {sc.hint}
                  </div>
                </div>
              </button>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
};
