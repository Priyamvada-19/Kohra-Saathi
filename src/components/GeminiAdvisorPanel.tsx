import { useState } from 'react';
import { Loader2, Send, Sparkles } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { isSupportedLanguage } from '../i18n/languages';
import { api } from '../services/api';
import type { JourneyAssessment, SimulationResponse, TravelMode } from '../types/kohra';
import { formatIST } from '../utils/riskStyles';

interface GeminiAdvisorPanelProps {
  journeyTitle: string;
  travelMode: TravelMode;
  departureIso: string;
  distanceKm: number;
  durationMin: number;
  assessment: JourneyAssessment;
  simulation?: SimulationResponse | null;
}

export function GeminiAdvisorPanel({
  journeyTitle,
  travelMode,
  departureIso,
  distanceKm,
  durationMin,
  assessment,
  simulation,
}: GeminiAdvisorPanelProps) {
  const { t, i18n } = useTranslation();
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState<string | null>(null);
  const [modelName, setModelName] = useState<string | null>(null);
  const [generatedAt, setGeneratedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const hasSimulation = Boolean(simulation?.comparisons?.length);
  const activeLocale = isSupportedLanguage(i18n.language) ? i18n.language : 'en';

  const presetQuestions = [t('advisor.preset1'), t('advisor.preset2'), t('advisor.preset3')];

  const askGemini = async (customQ?: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.askAdvisor({
        journeyTitle,
        travelMode,
        departureIso,
        distanceKm,
        durationMin,
        assessment,
        simulation: hasSimulation ? simulation : undefined,
        question: customQ ?? (question.trim() || undefined),
        locale: activeLocale,
      });
      setAnswer(res.answer);
      setModelName(res.model);
      setGeneratedAt(res.generatedAt);
    } catch (err) {
      setError((err as Error).message || t('common.unavailable'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <section className="ks-advisor-shell ks-animate-in">
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <div>
          <h3
            className="ks-display"
            style={{
              margin: 0,
              fontSize: 20,
              fontWeight: 700,
              color: 'var(--ks-deep-green)',
              display: 'flex',
              alignItems: 'center',
              gap: 8,
            }}
          >
            <Sparkles size={18} style={{ color: 'var(--ks-saffron-deep)' }} />
            {t('advisor.title')}
          </h3>
          <p className="ks-help-text" style={{ marginTop: 4 }}>
            {t('advisor.subtitle', { simPart: hasSimulation ? t('advisor.withSimPart') : '' })}
          </p>
        </div>

        <button
          type="button"
          onClick={() => askGemini('')}
          disabled={loading}
          className="ks-btn ks-btn--teal ks-btn--sm"
        >
          {loading
            ? t('advisor.generatingBtn')
            : hasSimulation
              ? t('advisor.explainSimBtn')
              : t('advisor.generateBtn')}
        </button>
      </div>

      <div className="ks-advisor-guide-grid">
        <div className="ks-advisor-guide-cell">
          <div style={{ fontWeight: 700, color: 'var(--ks-deep-green)', marginBottom: 3 }}>
            {t('advisor.structuredInsightsTitle')}
          </div>
          <div>{t('advisor.structuredInsightsDesc')}</div>
        </div>
        <div className="ks-advisor-guide-cell">
          <div style={{ fontWeight: 700, color: 'var(--ks-deep-green)', marginBottom: 3 }}>
            {t('advisor.structuredPrecautionsTitle')}
          </div>
          <div>{t('advisor.structuredPrecautionsDesc')}</div>
        </div>
        <div className="ks-advisor-guide-cell">
          <div style={{ fontWeight: 700, color: 'var(--ks-terracotta)', marginBottom: 3 }}>
            {t('advisor.structuredLimitsTitle')}
          </div>
          <div>{t('advisor.structuredLimitsDesc')}</div>
        </div>
      </div>

      {hasSimulation && (
        <div className="ks-alert-banner ks-alert-banner--info" style={{ fontSize: 12.5 }}>
          {t('advisor.simAttached', { count: simulation?.comparisons.length ?? 0 })}
        </div>
      )}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        {presetQuestions.map((q) => (
          <button
            key={q}
            type="button"
            onClick={() => {
              setQuestion(q);
              askGemini(q);
            }}
            disabled={loading}
            className="ks-btn ks-btn--outline ks-btn--sm"
            style={{ fontWeight: 600 }}
          >
            {q}
          </button>
        ))}
        {hasSimulation && (
          <button
            type="button"
            onClick={() => {
              const simQ = t('advisor.presetSim');
              setQuestion(simQ);
              askGemini(simQ);
            }}
            disabled={loading}
            className="ks-btn ks-btn--sm"
            style={{
              backgroundColor: '#FDF6E8',
              borderColor: 'var(--ks-saffron)',
              color: 'var(--ks-saffron-deep)',
              fontWeight: 700,
            }}
          >
            {t('advisor.presetSim')}
          </button>
        )}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (question.trim()) askGemini(question);
        }}
        style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}
      >
        <input
          type="text"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder={t('advisor.inputPlaceholder')}
          className="ks-input"
          style={{ flex: '1 1 260px' }}
        />
        <button
          type="submit"
          disabled={loading || !question.trim()}
          className="ks-btn ks-btn--navy"
        >
          {loading ? <Loader2 size={16} className="ks-spin" /> : <Send size={16} />}
          {t('advisor.askBtn')}
        </button>
      </form>

      {error && <div className="ks-alert-banner ks-alert-banner--error">{error}</div>}

      {answer && (
        <div className="ks-advisor-answer">
          <div style={{ fontSize: 14, lineHeight: 1.68, color: 'var(--ks-ink)', whiteSpace: 'pre-wrap' }}>
            {answer}
          </div>
          <div
            className="ks-mono"
            style={{
              paddingTop: 10,
              borderTop: '1px solid var(--ks-border)',
              fontSize: 11.5,
              color: 'var(--ks-ink-soft)',
            }}
          >
            {t('advisor.groundedFooter', {
              model: modelName || 'Gemini',
              time: formatIST(generatedAt, i18n.language, t('common.unavailable')),
            })}
          </div>
        </div>
      )}
    </section>
  );
}
