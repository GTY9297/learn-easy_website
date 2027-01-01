import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, ArrowUp, ExternalLink, Lightbulb, Lock, RefreshCw, Send, Sparkles, Wand2 } from 'lucide-react';
import { DOMAIN_LABEL, type GenerationError, type SkillDomain, type TutorStep } from '../types';
import { askTutor, localId } from '../lib/ai';
import { isAllowedLinkUrl, linkHost } from '../lib/schema';
import { retryBannerCopy } from '../lib/status';

export interface TutorContext {
  skill: string;
  level: string;
  nodeId: string;
  nodeTitle: string;
  domain: SkillDomain;
  step: TutorStep;
  /** Latest missed question or Rusty Check concept inside this lesson's scope. */
  latestMistake?: string;
}

interface TutorMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  steps?: string[];
  followUp?: string;
  links?: Array<{ title: string; url: string }>;
  source?: 'ai' | 'demo';
}

interface TutorStudioProps {
  context: TutorContext;
  locked: boolean;
  compact?: boolean;
  /** Previous lesson summary lines used as scoped starter prompts. */
  lessonSummary?: string[];
  onExitLock?: () => void;
}

export function TutorStudio({ context, locked, compact = false, lessonSummary = [], onExitLock }: TutorStudioProps) {
  const [messages, setMessages] = useState<TutorMessage[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<GenerationError | null>(null);
  const [pendingQuestion, setPendingQuestion] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => abortRef.current?.abort();
  }, []);

  // Switching lesson/step resets the thread and any pending error.
  useEffect(() => {
    abortRef.current?.abort();
    setMessages([]);
    setError(null);
    setPendingQuestion(null);
    setLoading(false);
  }, [context.nodeId, context.step]);

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, loading]);

  async function runAsk(question: string, mode: 'live' | 'fallback') {
    const trimmed = question.replace(/\s+/g, ' ').trim().slice(0, 600);
    if (trimmed.length < 3 || locked) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setPendingQuestion(trimmed);
    setError(null);
    setLoading(true);
    if (mode === 'live') {
      setMessages((current) => [...current, { id: localId('q'), role: 'user', text: trimmed }]);
      setInput('');
    }
    const result = await askTutor(
      {
        question: trimmed,
        skill: context.skill,
        level: context.level,
        nodeId: context.nodeId,
        nodeTitle: context.nodeTitle,
        step: context.step,
        domain: context.domain,
        ...(context.latestMistake ? { latestMistake: context.latestMistake } : {}),
      },
      { signal: controller.signal, ...(mode === 'fallback' ? { fallback: true } : {}) },
    ).catch((thrown: unknown) => {
      if (thrown instanceof DOMException && thrown.name === 'AbortError') return null;
      return { ok: false as const, error: { code: 'server-error', reason: 'Unexpected error while asking the tutor.', status: 500 } };
    });
    if (!result || controller.signal.aborted) return;
    setLoading(false);
    if (result.ok) {
      setMessages((current) => [
        ...current,
        {
          id: localId('a'),
          role: 'assistant',
          text: result.answer.answer,
          steps: result.answer.steps,
          followUp: result.answer.followUp,
          links: result.answer.links,
          source: result.source,
        },
      ]);
      setError(null);
      setPendingQuestion(null);
      return;
    }
    setError(result.error);
  }

  const starters = [
    ...(context.latestMistake
      ? [`Help me fix my latest mistake: ${context.latestMistake.slice(0, 90)}${context.latestMistake.length > 90 ? '…' : ''}`]
      : []),
    `Explain “${context.nodeTitle}” in simpler terms.`,
    `What is the most common mistake on “${context.nodeTitle}”?`,
    lessonSummary[0] ? `How do I apply this: ${lessonSummary[0]}` : `Give me a practice tip for “${context.nodeTitle}”.`,
  ].slice(0, 3);
  const banner = retryBannerCopy(error);

  return (
    <section className={`tutor-studio ${compact ? 'is-compact' : ''}`} data-testid="tutor-studio">
      <header className="tutor-head">
        
        <div>
          <span className="eyebrow"><Sparkles size={13} aria-hidden="true" /> Scoped doubt studio</span>
          <h2>{context.nodeTitle}</h2>
          <p className="stat-note">
            {context.skill} · {context.level} · {DOMAIN_LABEL[context.domain]} · phase: {context.step}
          </p>
        </div>
        {locked ? (
          <span className="badge badge-lock" data-testid="tutor-lock-badge">
            <Lock size={12} aria-hidden="true" /> Locked during active quiz
          </span>
        ) : (
          <span className="badge badge-leaf" data-testid="tutor-unlocked-badge">Unlocked · tutor ready</span>
        )}
      </header>

      {locked ? (
        <div className="tutor-locked" data-testid="tutor-locked-panel">
          <span className="tutor-locked-icon" aria-hidden="true"><Lock size={22} /></span>
          <h3>Active recall is yours alone</h3>
          <p>
            The AI Tutor is hard-locked while you are answering quiz questions or logging the active drill.
            Finish this step, then ask anything on the summary or during review.
          </p>
          {onExitLock ? (
            <button type="button" className="btn-3d btn-void btn-sm" onClick={onExitLock}>
              Back to the session
            </button>
          ) : null}
        </div>
      ) : (
        <>
          <div className="tutor-thread" ref={listRef} data-testid="tutor-thread" aria-live="polite">
            {messages.length === 0 && !loading ? (
              <div className="tutor-empty">
                
                <Lightbulb size={20} aria-hidden="true" />
                <p>
                  Ask a doubt about <strong>{context.nodeTitle}</strong>. The tutor is scoped to this lesson — it will not hand
                  you graded answers, and it never invents links outside the allowlist.
                  {context.latestMistake ? (
                    <span className="tutor-scope-mistake" data-testid="tutor-latest-mistake">
                      <strong>Latest mistake in scope:</strong> {context.latestMistake}
                    </span>
                  ) : null}
                </p>
              </div>
            ) : null}
            {messages.map((message) => (
              <article key={message.id} className={`tutor-msg is-${message.role}`} data-testid={`tutor-msg-${message.role}`}>
                {message.role === 'user' ? (
                  <p>{message.text}</p>
                ) : (
                  <>
                    <p>{message.text}</p>
                    {message.steps && message.steps.length > 0 ? (
                      <ol className="tutor-steps">
                        {message.steps.map((step, index) => <li key={index}>{step}</li>)}
                      </ol>
                    ) : null}
                    {message.followUp ? <p className="tutor-followup"><strong>Check yourself:</strong> {message.followUp}</p> : null}
                    {message.links && message.links.length > 0 ? (
                      <div className="tutor-links">
                        {message.links.filter((link) => isAllowedLinkUrl(link.url)).map((link) => (
                          <a key={link.url} href={link.url} target="_blank" rel="noopener noreferrer">
                            <ExternalLink size={12} aria-hidden="true" /> {link.title} · {linkHost(link.url)}
                          </a>
                        ))}
                      </div>
                    ) : null}
                    {message.source === 'demo' ? <span className="badge badge-amber">DEMO FALLBACK</span> : <span className="badge badge-leaf">LIVE AI</span>}
                  </>
                )}
              </article>
            ))}
            {loading ? (
              <div className="tutor-thinking" role="status" data-testid="tutor-thinking">
                <span className="dot-pulse" aria-hidden="true" /> Thinking about “{context.nodeTitle}”…
              </div>
            ) : null}
          </div>

          {error ? (
            <div className="banner-error banner-inline" role="alert" data-testid="tutor-error">
              <AlertTriangle size={18} aria-hidden="true" />
              <div>
                <strong>{banner.title}</strong>
                <p>{banner.detail}</p>
                <div className="banner-actions">
                  <button
                    type="button"
                    className="btn-3d btn-primary btn-sm"
                    data-testid="tutor-retry"
                    disabled={!pendingQuestion || loading}
                    onClick={() => pendingQuestion && void runAsk(pendingQuestion, 'live')}
                  >
                    <RefreshCw size={14} aria-hidden="true" /> Retry
                  </button>
                  <button
                    type="button"
                    className="btn-3d btn-void btn-sm"
                    data-testid="tutor-fallback"
                    disabled={!pendingQuestion || loading}
                    onClick={() => pendingQuestion && void runAsk(pendingQuestion, 'fallback')}
                  >
                    <Wand2 size={14} aria-hidden="true" /> Demo Fallback
                  </button>
                </div>
              </div>
            </div>
          ) : null}

          <div className="tutor-starters">
            {starters.map((starter) => (
              <button
                key={starter}
                type="button"
                className="pill-btn"
                disabled={loading}
                onClick={() => void runAsk(starter, 'live')}
              >
                {starter}
              </button>
            ))}
          </div>

          <form
            className="tutor-form"
            onSubmit={(event) => {
              event.preventDefault();
              void runAsk(input, 'live');
            }}
          >
            <label className="sr-only" htmlFor="tutor-question">Ask the AI Tutor</label>
            <textarea
              id="tutor-question"
              className="input-field tutor-textarea"
              data-testid="tutor-input"
              rows={compact ? 2 : 3}
              maxLength={600}
              placeholder={`Ask a doubt about “${context.nodeTitle}”…`}
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault();
                  void runAsk(input, 'live');
                }
              }}
            />
            <button
              type="submit"
              className="btn-3d btn-primary tutor-send"
              data-testid="tutor-ask"
              disabled={loading || input.trim().length < 3}
            >
              {loading ? <ArrowUp size={16} aria-hidden="true" /> : <Send size={16} aria-hidden="true" />}
              Ask
            </button>
          </form>
        </>
      )}
    </section>
  );
}
