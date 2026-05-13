import { useEffect, useEffectEvent, useMemo, useRef, useState, type ReactNode } from 'react';

import type {
  BootstrapPayload,
  BrowserPreference,
  ChatMessage,
  LlmProvider,
  LlmSettings,
  StudioMode,
  StudioState,
} from '@shared/types.js';

import electronLogo from '../electron/assets/electron_logo.png';
import './App.css';

type MainTab = 'chat' | 'draft' | 'latest';
type ThemeMode = 'light' | 'dark';
type StyleVariant = 'syntax' | 'keynote';
type MessageBlock =
  | { type: 'code'; language: string; code: string }
  | { type: 'heading'; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'quote'; text: string }
  | { type: 'list'; ordered: boolean; items: string[] };

const THEME_STORAGE_KEY = 'play-with-electron-theme';
const STYLE_STORAGE_KEY = 'play-with-electron-style-variant';
const HISTORY_STORAGE_KEY = 'play-with-electron-history-collapsed';

function App() {
  const [boot, setBoot] = useState<BootstrapPayload | null>(null);
  const [state, setState] = useState<StudioState | null>(null);
  const [prompt, setPrompt] = useState('');
  const [usePageContext, setUsePageContext] = useState(false);
  const [working, setWorking] = useState<string | null>(null);
  const [toast, setToast] = useState('');
  const [mainTab, setMainTab] = useState<MainTab>('chat');
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [editingHistorySessionId, setEditingHistorySessionId] = useState<string | null>(null);
  const [historyTitleDraft, setHistoryTitleDraft] = useState('');
  const [openSessionMenuId, setOpenSessionMenuId] = useState<string | null>(null);
  const [openSettingsMenu, setOpenSettingsMenu] = useState(false);
  const [showConnectionModal, setShowConnectionModal] = useState(false);
  const [settingsDraft, setSettingsDraft] = useState<LlmSettings | null>(null);
  const [visibleDelayMs, setVisibleDelayMs] = useState(1000);
  const [repeatCount, setRepeatCount] = useState(1);
  const [theme, setTheme] = useState<ThemeMode>(() => {
    const saved = globalThis.localStorage?.getItem(THEME_STORAGE_KEY);
    if (saved === 'light' || saved === 'dark') {
      return saved;
    }
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  });
  const [styleVariant, setStyleVariant] = useState<StyleVariant>(() => {
    const saved = globalThis.localStorage?.getItem(STYLE_STORAGE_KEY);
    return saved === 'keynote' ? 'keynote' : 'syntax';
  });
  const [historyCollapsed, setHistoryCollapsed] = useState<boolean>(() => {
    return globalThis.localStorage?.getItem(HISTORY_STORAGE_KEY) === 'true';
  });

  const activeSession = state?.sessions.find((session) => session.id === state.activeSessionId) ?? null;
  const urlInputRef = useRef<HTMLInputElement>(null);
  const chatScrollRef = useRef<HTMLDivElement>(null);
  const isSending = working === 'Sending to model';
  const isRunningTest = activeSession?.latestRun?.status === 'queued' || activeSession?.latestRun?.status === 'running';
  const visibleMessages = activeSession?.messages.filter((message) => message.role !== 'progress' && message.role !== 'system') ?? [];
  const activeProvider = settingsDraft?.activeProvider ?? boot?.appInfo.llmSettings.activeProvider ?? 'openai';
  const activeProviderSettings = settingsDraft?.providers[activeProvider] ?? null;

  const syncState = useEffectEvent((nextState: StudioState) => {
    setState(nextState);
  });

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  }, [theme]);

  useEffect(() => {
    document.documentElement.dataset.style = styleVariant;
    window.localStorage.setItem(STYLE_STORAGE_KEY, styleVariant);
  }, [styleVariant]);

  useEffect(() => {
    window.localStorage.setItem(HISTORY_STORAGE_KEY, String(historyCollapsed));
  }, [historyCollapsed]);

  useEffect(() => {
    let mounted = true;

    void window.studio.bootstrap().then((payload) => {
      if (!mounted) {
        return;
      }
      setBoot(payload);
      setState(payload.state);
    });

    const unsubscribe = window.studio.onEvent((event) => {
      if (event.type === 'state-changed') {
        syncState(event.state);
        return;
      }

      setToast(event.message);
    });

    return () => {
      mounted = false;
      unsubscribe();
    };
  }, [syncState]);

  useEffect(() => {
    if (activeSession && urlInputRef.current) {
      urlInputRef.current.value = activeSession.targetUrl;
    }
  }, [activeSession?.id]);

  useEffect(() => {
    if (activeSession) {
      setTitleDraft(activeSession.title);
      setEditingTitle(false);
    }
  }, [activeSession?.id, activeSession?.title]);

  useEffect(() => {
    if (mainTab !== 'chat') {
      return;
    }

    const scrollContainer = chatScrollRef.current;
    if (!scrollContainer) {
      return;
    }

    scrollContainer.scrollTop = scrollContainer.scrollHeight;
  }, [mainTab, activeSession?.id, visibleMessages.length, isSending, isRunningTest]);

  const sessionCountLabel = useMemo(() => {
    const count = state?.sessions.length ?? 0;
    return `${count} chat${count === 1 ? '' : 's'}`;
  }, [state?.sessions.length]);

  const runAction = async (label: string, action: () => Promise<unknown>) => {
    setWorking(label);
    setToast('');
    try {
      await action();
    } catch (error) {
      setToast(cleanUiError(error));
    } finally {
      setWorking(null);
    }
  };

  useEffect(() => {
    if (!toast) {
      return;
    }

    const timeout = window.setTimeout(() => setToast(''), 4200);
    return () => window.clearTimeout(timeout);
  }, [toast]);

  const openConnectionModal = () => {
    if (!boot) {
      return;
    }
    setSettingsDraft(structuredClone(boot.appInfo.llmSettings));
    setOpenSettingsMenu(false);
    setShowConnectionModal(true);
  };

  const persistTargetUrl = async () => {
    if (!activeSession) {
      return;
    }

    const nextUrl = urlInputRef.current?.value ?? '';

    await runAction('Saving base URL', () =>
      window.studio.updateTargetUrl({
        sessionId: activeSession.id,
        targetUrl: nextUrl,
      }),
    );
  };

  const currentTargetUrl = () => urlInputRef.current?.value ?? activeSession?.targetUrl ?? '';

  const ensureConfigured = (): boolean => {
    if (boot?.appInfo.llmConfigured) {
      return true;
    }

    setToast('Add an API key and model before sending a prompt.');
    openConnectionModal();
    return false;
  };

  const sendPrompt = async () => {
    if (!activeSession || !prompt.trim() || !ensureConfigured()) {
      return;
    }

    const nextPrompt = prompt.trim();
    setPrompt('');
    setWorking('Sending to model');
    setToast('');
    try {
      await window.studio.sendMessage({
        sessionId: activeSession.id,
        prompt: nextPrompt,
        targetUrl: currentTargetUrl(),
        usePageContext,
      });
    } catch (error) {
      setPrompt(nextPrompt);
      setToast(cleanUiError(error));
    } finally {
      setWorking(null);
    }
  };

  const approveAndGenerate = async () => {
    if (!activeSession || !ensureConfigured()) {
      return;
    }

    setPrompt('');
    setWorking('Sending to model');
    setToast('');
    try {
      await window.studio.sendMessage({
        sessionId: activeSession.id,
        prompt:
          'The plan looks good. Generate the Playwright test now, keep it hardened, and make the reply concise.',
        targetUrl: currentTargetUrl(),
        usePageContext,
      });
      setMainTab('draft');
    } catch (error) {
      setToast(cleanUiError(error));
    } finally {
      setWorking(null);
    }
  };

  const updateMode = async (mode: StudioMode) => {
    if (!activeSession) {
      return;
    }

    await runAction(`Switching to ${mode}`, () =>
      window.studio.updateMode({ sessionId: activeSession.id, mode }),
    );
    setMainTab(mode === 'execution' ? 'latest' : 'chat');
  };

  const saveTitle = async () => {
    if (!activeSession) {
      return;
    }
    await runAction('Renaming chat', () =>
      window.studio.updateSessionTitle({
        sessionId: activeSession.id,
        title: titleDraft,
      }),
    );
    setEditingTitle(false);
  };

  const startRenameSession = (sessionId: string, title: string) => {
    setOpenSessionMenuId(null);
    setEditingHistorySessionId(sessionId);
    setHistoryTitleDraft(title);
  };

  const saveHistoryTitle = async (sessionId: string) => {
    const nextTitle = historyTitleDraft.trim();
    if (!nextTitle) {
      setEditingHistorySessionId(null);
      setHistoryTitleDraft('');
      return;
    }

    await runAction('Renaming chat', () =>
      window.studio.updateSessionTitle({
        sessionId,
        title: nextTitle,
      }),
    );
    setEditingHistorySessionId(null);
    setHistoryTitleDraft('');
  };

  const updateDraftProvider = (provider: LlmProvider) => {
    setSettingsDraft((current) =>
      current
        ? {
            ...current,
            activeProvider: provider,
          }
        : current,
    );
  };

  const updateDraftProviderField = (field: 'apiKey' | 'model' | 'baseUrl' | 'organization' | 'project', value: string) => {
    setSettingsDraft((current) => {
      if (!current) {
        return current;
      }

      return {
        ...current,
        providers: {
          ...current.providers,
          [current.activeProvider]: {
            ...current.providers[current.activeProvider],
            [field]: value,
          },
        },
      };
    });
  };

  const saveConnectionSettings = async () => {
    if (!settingsDraft) {
      return;
    }

    setWorking('Saving LLM settings');
    setToast('');
    try {
      const payload = await window.studio.updateLlmSettings({ settings: settingsDraft });
      setBoot(payload);
      setState(payload.state);
      setShowConnectionModal(false);
      setToast('LLM settings updated.');
    } catch (error) {
      setToast(cleanUiError(error));
    } finally {
      setWorking(null);
    }
  };

  const saveBrowserPreference = async (browserPreference: BrowserPreference) => {
    setWorking('Saving browser');
    setToast('');
    try {
      const payload = await window.studio.updateBrowserPreference({ browserPreference });
      setBoot(payload);
      setState(payload.state);
      setOpenSettingsMenu(false);
      setToast(browserPreference === 'msedge' ? 'Microsoft Edge selected.' : 'Bundled Chromium selected.');
    } catch (error) {
      setToast(cleanUiError(error));
    } finally {
      setWorking(null);
    }
  };

  if (!boot || !state || !activeSession) {
    return <div className="app-shell loading">Loading studio…</div>;
  }

  return (
    <>
      <div className="window-drag-region" />
      <div className={`app-shell ${historyCollapsed ? 'history-collapsed' : ''}`}>
        <aside className="history-pane">
          <div className="history-header">
            <div className="history-brand">
              {!historyCollapsed ? (
                <>
                  <p className="overline">Play with Electron</p>
                  <div className="history-title-row">
                    <h1>Chats</h1>
                    <div className="history-style-switcher">
                      <button
                        className="icon-menu-button"
                        type="button"
                        aria-label="Open settings menu"
                        onClick={() => {
                          setOpenSessionMenuId(null);
                          setOpenSettingsMenu(true);
                        }}
                      >
                        <CogIcon />
                      </button>
                    </div>
                  </div>
                </>
              ) : (
                <div className="collapsed-app-mark" aria-hidden="true">
                  <img src={electronLogo} alt="" />
                </div>
              )}
            </div>
            {!historyCollapsed ? (
              <div className="history-summary">
                <button
                  className={`provider-badge clickable ${boot.appInfo.llmConfigured ? 'online' : 'offline'}`}
                  type="button"
                  onClick={openConnectionModal}
                >
                  {boot.appInfo.providerLabel}
                </button>
                <span className="summary-pill">{sessionCountLabel}</span>
              </div>
            ) : null}
            {!historyCollapsed ? <div className="history-divider" /> : null}
            <div className="header-actions">
              {!historyCollapsed ? (
                <div className="header-actions-center">
                  <button
                    className="primary-button icon-button"
                    type="button"
                    onClick={() => runAction('Creating session', () => window.studio.createSession())}
                    aria-label="New chat"
                  >
                    +
                  </button>
                </div>
              ) : null}
              <button
                className="icon-toggle"
                type="button"
                onClick={() => setHistoryCollapsed((current) => !current)}
                aria-label={historyCollapsed ? 'Expand chats' : 'Collapse chats'}
              >
                <SidebarToggleIcon collapsed={historyCollapsed} />
              </button>
            </div>
          </div>

          {!historyCollapsed ? (
            <div className="history-list">
              {state.sessions.map((session) => (
                <div key={session.id} className={`history-item ${session.id === activeSession.id ? 'active' : ''}`}>
                  {editingHistorySessionId === session.id ? (
                    <input
                      className="history-title-input"
                      type="text"
                      value={historyTitleDraft}
                      onChange={(event) => setHistoryTitleDraft(event.target.value)}
                      onBlur={() => void saveHistoryTitle(session.id)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault();
                          void saveHistoryTitle(session.id);
                        }
                        if (event.key === 'Escape') {
                          setEditingHistorySessionId(null);
                          setHistoryTitleDraft('');
                        }
                      }}
                      autoFocus
                    />
                  ) : (
                    <button
                      className="history-link"
                      type="button"
                      onClick={() => {
                        void window.studio.setActiveSession(session.id);
                        if (urlInputRef.current) {
                          urlInputRef.current.value = session.targetUrl;
                        }
                        setOpenSessionMenuId(null);
                        setOpenSettingsMenu(false);
                      }}
                    >
                      <strong>{session.title}</strong>
                    </button>
                  )}
                  <div className="history-item-actions">
                    <button
                      className="icon-menu-button"
                      type="button"
                      aria-label={`Chat actions for ${session.title}`}
                      onClick={() => {
                        setOpenSettingsMenu(false);
                        setOpenSessionMenuId((current) => (current === session.id ? null : session.id));
                      }}
                    >
                      ...
                    </button>
                    {openSessionMenuId === session.id ? (
                      <div className="history-item-menu history-actions-menu">
                        <button className="menu-item-button" type="button" onClick={() => startRenameSession(session.id, session.title)}>
                          Rename
                        </button>
                        <button
                          className="menu-item-button danger"
                          type="button"
                          onClick={() => {
                            setOpenSessionMenuId(null);
                            void runAction('Deleting session', () => window.studio.deleteSession(session.id));
                          }}
                        >
                          Delete
                        </button>
                      </div>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          ) : null}
        </aside>

        <main className="workspace-pane">
          <header className="topbar">
            <div className="panel-stack">
              {editingTitle ? (
                <div className="title-editor">
                  <input
                    className="title-input"
                    type="text"
                    value={titleDraft}
                    onChange={(event) => setTitleDraft(event.target.value)}
                    onBlur={() => void saveTitle()}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        void saveTitle();
                      }
                      if (event.key === 'Escape') {
                        setEditingTitle(false);
                        setTitleDraft(activeSession.title);
                      }
                    }}
                    autoFocus
                  />
                </div>
              ) : (
                <div className="title-display">
                  <h2
                    className="editable-title"
                    onClick={() => setEditingTitle(true)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        setEditingTitle(true);
                      }
                    }}
                    role="button"
                    tabIndex={0}
                  >
                    {activeSession.title}
                  </h2>
                </div>
              )}
            </div>

            <div className="topbar-actions">
              <div className="segmented-control" role="tablist" aria-label="Mode">
                <button
                  className={`tab-button ${activeSession.mode === 'development' ? 'selected' : ''}`}
                  type="button"
                  onClick={() => void updateMode('development')}
                >
                  Development
                </button>
                <button
                  className={`tab-button ${activeSession.mode === 'execution' ? 'selected' : ''}`}
                  type="button"
                  onClick={() => void updateMode('execution')}
                >
                  Execution
                </button>
              </div>

              <button
                className="theme-toggle"
                type="button"
                onClick={() => setTheme((current) => (current === 'light' ? 'dark' : 'light'))}
                aria-label={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}
              >
                <ThemeIcon theme={theme} />
              </button>
            </div>
          </header>

          <section className={`control-bar ${activeSession.mode === 'execution' ? 'execution-controls' : ''}`}>
            {activeSession.mode === 'development' ? (
              <div className="panel-stack">
                <input
                  id="base-url"
                  ref={urlInputRef}
                  type="text"
                  placeholder="Base URL, e.g. https://example.com"
                  defaultValue={activeSession.targetUrl}
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                  onBlur={() => {
                    if ((urlInputRef.current?.value ?? '') !== activeSession.targetUrl) {
                      void persistTargetUrl();
                    }
                  }}
                />
              </div>
            ) : null}

            <div className="control-actions">
              {activeSession.mode === 'development' ? (
                <button className="secondary-button" type="button" onClick={() => void persistTargetUrl()}>
                  Save URL
                </button>
              ) : null}
              <button
                className="secondary-button"
                type="button"
                onClick={() =>
                  runAction('Opening browser', () =>
                    window.studio.openPreview({
                      sessionId: activeSession.id,
                      targetUrl: currentTargetUrl(),
                    }),
                  )
                }
              >
                Open Browser
              </button>
              {activeSession.mode === 'development' ? (
                <>
                  {activeSession.recording.status === 'recording' ? (
                    <button
                      className="secondary-button"
                      type="button"
                      onClick={() => runAction('Stopping recorder', () => window.studio.stopRecording(activeSession.id))}
                    >
                      Stop Recording
                    </button>
                  ) : (
                    <button
                      className="secondary-button"
                      type="button"
                      onClick={() =>
                        runAction('Starting recorder', () =>
                          window.studio.startRecording({
                            sessionId: activeSession.id,
                            targetUrl: currentTargetUrl(),
                          }),
                        )
                      }
                    >
                      Start Recording
                    </button>
                  )}
                  <button
                    className="secondary-button"
                    type="button"
                    onClick={() => runAction('Importing recording', () => window.studio.importRecording(activeSession.id).then(() => setMainTab('draft')))}
                    disabled={!activeSession.recording.outputPath}
                  >
                    Import Recording
                  </button>
                </>
              ) : (
                <div className="run-actions">
                  <span className="run-label">Run Test</span>
                  <label className="run-delay-control">
                    <span>Visible pace</span>
                    <select value={visibleDelayMs} onChange={(event) => setVisibleDelayMs(Number(event.target.value))}>
                      <option value={700}>0.7s</option>
                      <option value={1000}>1s</option>
                      <option value={2000}>2s</option>
                      <option value={3000}>3s</option>
                    </select>
                  </label>
                  <label className="run-delay-control">
                    <span>Repeat</span>
                    <input
                      className="repeat-input"
                      type="number"
                      min={1}
                      max={100}
                      value={repeatCount}
                      onChange={(event) => setRepeatCount(clampRepeatCount(event.target.value))}
                    />
                  </label>
                  {isRunningTest ? (
                    <button
                      className="danger-button"
                      type="button"
                      onClick={() => runAction('Stopping test', () => window.studio.stopTest(activeSession.id))}
                    >
                      Stop Test
                    </button>
                  ) : null}
                  <button
                    className="secondary-button"
                    type="button"
                    onClick={() =>
                      runAction('Running headless test', () =>
                        window.studio.runTest({
                          sessionId: activeSession.id,
                          executionView: 'background',
                          repeatCount,
                        }),
                      )
                    }
                    disabled={!activeSession.draft}
                  >
                    Run Background
                  </button>
                  <button
                    className="secondary-button"
                    type="button"
                    onClick={() =>
                      runAction('Running visible test', () =>
                        window.studio.runTest({
                          sessionId: activeSession.id,
                          executionView: 'visible',
                          visibleDelayMs,
                          repeatCount,
                        }),
                      )
                    }
                    disabled={!activeSession.draft}
                  >
                    Run Visible
                  </button>
                </div>
              )}
            </div>
          </section>

          {toast ? <div className="toast">{toast}</div> : null}

          <section className="main-tabs" role="tablist" aria-label="Content">
            <button className={`tab-button ${mainTab === 'chat' ? 'selected' : ''}`} type="button" onClick={() => setMainTab('chat')}>
              Chat
            </button>
            <button className={`tab-button ${mainTab === 'draft' ? 'selected' : ''}`} type="button" onClick={() => setMainTab('draft')}>
              Draft
            </button>
            <button className={`tab-button ${mainTab === 'latest' ? 'selected' : ''}`} type="button" onClick={() => setMainTab('latest')}>
              Latest Run
            </button>
          </section>

          {mainTab === 'chat' ? (
            <section className="chat-panel single-panel">
              <div className="chat-header">
                <div>
                  <h3>Chat</h3>
                </div>
                <div className="chat-status">
                  <span className="summary-pill">
                    {isSending ? 'Working on test…' : isRunningTest ? 'Executing test…' : `Recorder: ${activeSession.recording.status}`}
                  </span>
                </div>
              </div>

              <div className="chat-scroll" ref={chatScrollRef}>
                <div className="chat-table">
                  {visibleMessages.map((message) => (
                    <article key={message.id} className={`chat-row ${message.role} ${message.tone ?? 'default'}`}>
                      <span className="chat-author">{labelForMessage(message.role)}</span>
                      <FormattedMessage text={message.text} />
                      <time className="chat-time">{formatDate(message.createdAt)}</time>
                    </article>
                  ))}
                  {isSending ? (
                    <article className="chat-row assistant pending">
                      <span className="chat-author">Assistant</span>
                      <div className="chat-message">
                        <div className="typing-loader" aria-label="Assistant is thinking">
                          <span />
                          <span />
                          <span />
                        </div>
                      </div>
                      <time className="chat-time">…</time>
                    </article>
                  ) : null}
                  {isRunningTest ? (
                    <article className="chat-row assistant pending">
                      <span className="chat-author">Run</span>
                      <FormattedMessage text="Executing test…" />
                      <time className="chat-time">…</time>
                    </article>
                  ) : null}
                </div>
              </div>

              <div className="composer-panel">
                <textarea
                  placeholder="Describe the flow in English. Example: log in, create a project, invite a user, and verify the success toast."
                  value={prompt}
                  onChange={(event) => setPrompt(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.shiftKey) {
                      event.preventDefault();
                      void sendPrompt();
                    }
                  }}
                />

                {!boot.appInfo.llmConfigured ? (
                  <div className="notice-banner embedded compact-banner">
                    Connect an LLM to start drafting. Pick a provider, add an API key, and choose a model.
                  </div>
                ) : null}

                <div className="composer-actions">
                  <label className="check-row compact">
                    <input
                      type="checkbox"
                      checked={usePageContext}
                      onChange={(event) => setUsePageContext(event.target.checked)}
                    />
                    Use MCP page while drafting
                  </label>
                  <div className="composer-button-row">
                    <button className="primary-button" type="button" onClick={() => void sendPrompt()} disabled={isSending}>
                      Send
                    </button>
                    <button className="secondary-button" type="button" onClick={() => void approveAndGenerate()} disabled={isSending}>
                      Generate Test
                    </button>
                  </div>
                </div>
              </div>
            </section>
          ) : null}

          {mainTab === 'draft' ? (
            <section className="inspector-panel single-panel">
              <div className="inspector-scroll">
                <section className="inspector-section">
                  <div className="section-heading">
                    <h3>Draft Test</h3>
                    <div className="inline-actions">
                      <button
                        className="danger-button"
                        type="button"
                        onClick={() => runAction('Deleting test', () => window.studio.deleteDraft(activeSession.id))}
                        disabled={!activeSession.draft}
                      >
                        Delete Test
                      </button>
                    </div>
                  </div>

                  <table className="data-table">
                    <tbody>
                      <tr>
                        <th>Source</th>
                        <td>{activeSession.draft?.source ?? 'none'}</td>
                      </tr>
                      <tr>
                        <th>Target URL</th>
                        <td>{activeSession.draft?.targetUrl || activeSession.targetUrl || 'Not set'}</td>
                      </tr>
                      <tr>
                        <th>Steps</th>
                        <td>{activeSession.draft?.steps.length ?? 0}</td>
                      </tr>
                      <tr>
                        <th>Selector notes</th>
                        <td>{activeSession.draft?.selectorNotes.length ?? 0}</td>
                      </tr>
                      <tr>
                        <th>Latency</th>
                        <td>{formatMs(activeSession.lastLlmLatencyMs)}</td>
                      </tr>
                    </tbody>
                  </table>

                  <p className="section-copy">
                    {activeSession.draft?.summary ?? 'No generated draft yet. Use the Chat tab to ask the assistant for one.'}
                  </p>

                  <div className="table-group">
                    <p className="mini-heading">Steps</p>
                    <table className="grid-table">
                      <thead>
                        <tr>
                          <th>Step</th>
                          <th>Instruction</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(activeSession.draft?.steps ?? []).map((step) => (
                          <tr key={`${step.title}-${step.instruction}`}>
                            <td>{step.title}</td>
                            <td>{step.instruction}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <details className="code-details" open={Boolean(activeSession.draft?.code)}>
                    <summary>Generated Playwright Code</summary>
                    <pre className="code-preview">{activeSession.draft?.code ?? '// No generated test yet.'}</pre>
                  </details>
                </section>
              </div>
            </section>
          ) : null}

          {mainTab === 'latest' ? (
            <section className="inspector-panel single-panel">
              <div className="inspector-scroll">
                <section className="inspector-section">
                  <div className="section-heading">
                    <h3>Latest Run</h3>
                    <span className="summary-pill">{activeSession.latestRun?.status ?? 'idle'}</span>
                  </div>

                  {activeSession.mode !== 'execution' ? (
                    <div className="notice-banner embedded">
                      Switch to Execution mode to run the current draft. Drafting in chat never executes automatically.
                    </div>
                  ) : null}

                  <table className="data-table">
                    <tbody>
                      <tr>
                        <th>Status</th>
                        <td>{activeSession.latestRun?.status ?? 'idle'}</td>
                      </tr>
                      <tr>
                        <th>Current step</th>
                        <td>{activeSession.latestRun?.currentStep ?? 'Waiting for execution'}</td>
                      </tr>
                      <tr>
                        <th>Duration</th>
                        <td>{formatMs(activeSession.latestRun?.durationMs)}</td>
                      </tr>
                      <tr>
                        <th>Execution view</th>
                        <td>{activeSession.latestRun?.executionView ?? 'n/a'}</td>
                      </tr>
                      <tr>
                        <th>Diagnostics</th>
                        <td>{activeSession.latestRun?.diagnostics.length ?? 0}</td>
                      </tr>
                      <tr>
                        <th>Terminal</th>
                        <td>{activeSession.latestRun?.terminalOutput ? 'Available' : 'No output yet'}</td>
                      </tr>
                    </tbody>
                  </table>

                  <div className="inline-actions">
                    {activeSession.latestRun?.status === 'failed' ? (
                      <button
                        className="secondary-button"
                        type="button"
                        onClick={() =>
                          runAction('Troubleshooting failure', () =>
                            window.studio.troubleshootLatestFailure(activeSession.id).then(() => setMainTab('draft')),
                          )
                        }
                      >
                        Troubleshoot Failure
                      </button>
                    ) : null}
                    {activeSession.latestRun?.htmlReportPath ? (
                      <button className="secondary-button" type="button" onClick={() => void window.studio.openPath(activeSession.latestRun!.htmlReportPath!)}>
                        Open HTML Report
                      </button>
                    ) : null}
                    {activeSession.latestRun?.pdfReportPath ? (
                      <button className="secondary-button" type="button" onClick={() => void window.studio.openPath(activeSession.latestRun!.pdfReportPath!)}>
                        Open PDF Report
                      </button>
                    ) : null}
                  </div>

                  <div className="table-group">
                    <details className="code-details">
                      <summary>Terminal Output</summary>
                      <pre className="code-preview">{activeSession.latestRun?.terminalOutput ?? 'No terminal output yet.'}</pre>
                    </details>
                  </div>

                  <div className="table-group">
                    <p className="mini-heading">Step Metrics</p>
                    <table className="grid-table">
                      <thead>
                        <tr>
                          <th>Step</th>
                          <th>Status</th>
                          <th>Time</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(activeSession.latestRun?.stepMetrics ?? []).map((metric) => (
                          <tr key={`${metric.title}-${metric.status}-${metric.durationMs ?? 0}`}>
                            <td>{metric.title}</td>
                            <td>{metric.status}</td>
                            <td>{formatMs(metric.durationMs)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <div className="table-group">
                    <p className="mini-heading">Diagnostics</p>
                    <table className="grid-table">
                      <tbody>
                        {(activeSession.latestRun?.diagnostics ?? []).map((diagnostic) => (
                          <tr key={diagnostic}>
                            <td>{diagnostic}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              </div>
            </section>
          ) : null}
        </main>
      </div>

      {openSettingsMenu ? (
        <div className="modal-backdrop" role="presentation" onClick={() => setOpenSettingsMenu(false)}>
          <div className="modal-card settings-modal-card" role="dialog" aria-modal="true" aria-labelledby="studio-settings-title" onClick={(event) => event.stopPropagation()}>
            <div className="modal-header">
              <div>
                <p className="overline">Studio</p>
                <h3 id="studio-settings-title">Settings</h3>
              </div>
              <button className="icon-menu-button" type="button" aria-label="Close settings" onClick={() => setOpenSettingsMenu(false)}>
                ×
              </button>
            </div>

            <div className="settings-modal-grid">
              <section className="settings-card">
                <div>
                  <p className="menu-section-label">Themes</p>
                  <h4>Interface Style</h4>
                  <p className="settings-card-copy">Choose the visual theme for the studio workspace.</p>
                </div>
                <div className="settings-option-row" role="group" aria-label="Interface theme">
                  <button
                    className={`settings-choice ${styleVariant === 'syntax' ? 'selected' : ''}`}
                    type="button"
                    onClick={() => setStyleVariant('syntax')}
                  >
                    Syntax
                  </button>
                  <button
                    className={`settings-choice ${styleVariant === 'keynote' ? 'selected' : ''}`}
                    type="button"
                    onClick={() => setStyleVariant('keynote')}
                  >
                    Keynote
                  </button>
                </div>
              </section>

              <section className="settings-card">
                <div>
                  <p className="menu-section-label">API Keys</p>
                  <h4>LLM Connection</h4>
                  <p className="settings-card-copy">Manage provider credentials, endpoints, and the active model.</p>
                </div>
                <button className="secondary-button" type="button" onClick={openConnectionModal}>
                  Manage Connections
                </button>
              </section>

              <section className="settings-card settings-card-wide">
                <div>
                  <p className="menu-section-label">Browser</p>
                  <h4>Execution Browser</h4>
                  <p className="settings-card-copy">Pick which browser Playwright should use for previews, recording, and test execution.</p>
                </div>
                <div className="settings-option-row" role="group" aria-label="Execution browser">
                  <button
                    className={`settings-choice ${boot.appInfo.browserPreference === 'chromium' ? 'selected' : ''}`}
                    type="button"
                    onClick={() => void saveBrowserPreference('chromium')}
                  >
                    Bundled Chromium
                  </button>
                  <button
                    className={`settings-choice ${boot.appInfo.browserPreference === 'msedge' ? 'selected' : ''}`}
                    type="button"
                    onClick={() => void saveBrowserPreference('msedge')}
                  >
                    Microsoft Edge
                  </button>
                </div>
              </section>
            </div>
          </div>
        </div>
      ) : null}

      {showConnectionModal && settingsDraft && activeProviderSettings ? (
        <div className="modal-backdrop" role="presentation" onClick={() => setShowConnectionModal(false)}>
          <div className="modal-card" role="dialog" aria-modal="true" aria-labelledby="llm-settings-title" onClick={(event) => event.stopPropagation()}>
            <div className="modal-header">
              <div>
                <p className="overline">Connections</p>
                <h3 id="llm-settings-title">API Keys & Model</h3>
              </div>
              <button className="icon-menu-button" type="button" aria-label="Close connection settings" onClick={() => setShowConnectionModal(false)}>
                ×
              </button>
            </div>

            <div className="modal-grid">
              <label className="field-group">
                <span>Provider</span>
                <select value={activeProvider} onChange={(event) => updateDraftProvider(event.target.value as LlmProvider)}>
                  <option value="openai">OpenAI</option>
                  <option value="anthropic">Anthropic</option>
                  <option value="gemini">Gemini</option>
                  <option value="openai-compatible">OpenAI-compatible</option>
                </select>
              </label>

              <label className="field-group">
                <span>Model</span>
                <input
                  type="text"
                  value={activeProviderSettings.model}
                  placeholder={modelPlaceholder(activeProvider)}
                  onChange={(event) => updateDraftProviderField('model', event.target.value)}
                />
              </label>

              <label className="field-group field-group-wide">
                <span>API Key</span>
                <input
                  type="password"
                  value={activeProviderSettings.apiKey}
                  placeholder={apiKeyPlaceholder(activeProvider)}
                  onChange={(event) => updateDraftProviderField('apiKey', event.target.value)}
                />
              </label>

              <label className="field-group field-group-wide">
                <span>{activeProvider === 'openai-compatible' ? 'Base URL' : 'Endpoint Override'}</span>
                <input
                  type="text"
                  value={activeProviderSettings.baseUrl}
                  placeholder={baseUrlPlaceholder(activeProvider)}
                  onChange={(event) => updateDraftProviderField('baseUrl', event.target.value)}
                />
                <small className="field-help">
                  {activeProvider === 'openai-compatible'
                    ? 'Required. Example: https://openrouter.ai/api/v1'
                    : 'Optional. Leave this as the default unless you need a custom gateway or proxy.'}
                </small>
              </label>

              {activeProvider === 'openai' ? (
                <>
                  <label className="field-group">
                    <span>Organization</span>
                    <input
                      type="text"
                      value={activeProviderSettings.organization ?? ''}
                      placeholder="Optional"
                      onChange={(event) => updateDraftProviderField('organization', event.target.value)}
                    />
                  </label>

                  <label className="field-group">
                    <span>Project</span>
                    <input
                      type="text"
                      value={activeProviderSettings.project ?? ''}
                      placeholder="Optional"
                      onChange={(event) => updateDraftProviderField('project', event.target.value)}
                    />
                  </label>
                </>
              ) : null}
            </div>

            <div className="modal-footer">
              <p className="subtle-copy">
                The selected provider becomes the active assistant for new prompts. Saved fields are stored locally for this app.
              </p>
              <div className="inline-actions">
                <button className="secondary-button" type="button" onClick={() => setShowConnectionModal(false)}>
                  Cancel
                </button>
                <button className="primary-button" type="button" onClick={() => void saveConnectionSettings()}>
                  Save Connection
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}

function labelForMessage(role: ChatMessage['role']): string {
  switch (role) {
    case 'assistant':
      return 'Assistant';
    case 'user':
      return 'You';
    case 'progress':
      return 'Run';
    default:
      return 'System';
  }
}

function modelPlaceholder(provider: LlmProvider): string {
  switch (provider) {
    case 'openai':
      return 'gpt-4.1-mini';
    case 'anthropic':
      return 'claude-sonnet';
    case 'gemini':
      return 'gemini-2.5-pro';
    case 'openai-compatible':
      return 'mistral-small, llama-4, etc.';
    default:
      return 'Model name';
  }
}

function baseUrlPlaceholder(provider: LlmProvider): string {
  switch (provider) {
    case 'openai':
      return 'https://api.openai.com/v1';
    case 'anthropic':
      return 'https://api.anthropic.com';
    case 'gemini':
      return 'https://generativelanguage.googleapis.com';
    case 'openai-compatible':
      return 'https://your-provider.example.com/v1';
    default:
      return 'https://api.example.com';
  }
}

function apiKeyPlaceholder(provider: LlmProvider): string {
  switch (provider) {
    case 'openai':
      return 'sk-...';
    case 'anthropic':
      return 'sk-ant-...';
    case 'gemini':
      return 'AIza...';
    case 'openai-compatible':
      return 'Provider API key';
    default:
      return 'API key';
  }
}

function cleanUiError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw
    .replace(/^Error invoking remote method '[^']+':\s*/i, '')
    .replace(/^Error:\s*/i, '')
    .trim();
}

function formatDate(value: string): string {
  return new Date(value).toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
  });
}

function formatMs(value?: number): string {
  return typeof value === 'number' ? `${value} ms` : 'n/a';
}

function clampRepeatCount(value: string): number {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < 1) {
    return 1;
  }

  return Math.min(parsed, 100);
}

function FormattedMessage({ text }: { text: string }) {
  const blocks = useMemo(() => parseMessageBlocks(text), [text]);

  return (
    <div className="chat-message">
      {blocks.map((block, index) => {
        if (block.type === 'code') {
          return (
            <figure className="chat-code-block" key={`${block.type}-${index}`}>
              {block.language ? <figcaption>{displayLanguage(block.language)}</figcaption> : null}
              <pre>
                <code>{block.code}</code>
              </pre>
            </figure>
          );
        }

        if (block.type === 'heading') {
          return <h4 key={`${block.type}-${index}`}>{renderInlineText(block.text)}</h4>;
        }

        if (block.type === 'quote') {
          return <blockquote key={`${block.type}-${index}`}>{renderInlineText(block.text)}</blockquote>;
        }

        if (block.type === 'list') {
          const ListTag = block.ordered ? 'ol' : 'ul';
          return (
            <ListTag key={`${block.type}-${index}`}>
              {block.items.map((item, itemIndex) => (
                <li key={`${item}-${itemIndex}`}>{renderInlineText(item)}</li>
              ))}
            </ListTag>
          );
        }

        return <p key={`${block.type}-${index}`}>{renderInlineText(block.text)}</p>;
      })}
    </div>
  );
}

function parseMessageBlocks(text: string): MessageBlock[] {
  const blocks: MessageBlock[] = [];
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];
    const trimmed = line.trim();

    if (!trimmed) {
      index += 1;
      continue;
    }

    const fence = trimmed.match(/^```([A-Za-z0-9_-]*)\s*$/);
    if (fence) {
      const language = normalizeCodeLanguage(fence[1] ?? '');
      const codeLines: string[] = [];
      index += 1;

      while (index < lines.length && !lines[index].trim().startsWith('```')) {
        codeLines.push(lines[index]);
        index += 1;
      }

      blocks.push({ type: 'code', language, code: codeLines.join('\n').replace(/\n+$/, '') });
      index += index < lines.length ? 1 : 0;
      continue;
    }

    const heading = trimmed.match(/^#{1,4}\s+(.+)$/);
    if (heading?.[1]) {
      blocks.push({ type: 'heading', text: heading[1].trim() });
      index += 1;
      continue;
    }

    const unordered = trimmed.match(/^[-*]\s+(.+)$/);
    const ordered = trimmed.match(/^\d+[.)]\s+(.+)$/);
    if (unordered || ordered) {
      const items: string[] = [];
      const isOrdered = Boolean(ordered);

      while (index < lines.length) {
        const itemMatch = lines[index].trim().match(isOrdered ? /^\d+[.)]\s+(.+)$/ : /^[-*]\s+(.+)$/);
        if (!itemMatch?.[1]) {
          break;
        }
        items.push(itemMatch[1].trim());
        index += 1;
      }

      blocks.push({ type: 'list', ordered: isOrdered, items });
      continue;
    }

    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (index < lines.length && lines[index].trim().startsWith('>')) {
        quoteLines.push(lines[index].trim().replace(/^>\s?/, ''));
        index += 1;
      }
      blocks.push({ type: 'quote', text: quoteLines.join(' ') });
      continue;
    }

    const paragraphLines: string[] = [trimmed];
    index += 1;
    while (index < lines.length) {
      const next = lines[index].trim();
      if (
        !next ||
        next.startsWith('```') ||
        /^#{1,4}\s+/.test(next) ||
        /^[-*]\s+/.test(next) ||
        /^\d+[.)]\s+/.test(next) ||
        next.startsWith('>')
      ) {
        break;
      }
      paragraphLines.push(next);
      index += 1;
    }

    blocks.push({ type: 'paragraph', text: paragraphLines.join(' ') });
  }

  return blocks.length ? blocks : [{ type: 'paragraph', text }];
}

function renderInlineText(text: string): ReactNode[] {
  return text.split(/(`[^`]+`)/g).map((part, index) => {
    if (part.startsWith('`') && part.endsWith('`')) {
      return <code key={index}>{part.slice(1, -1)}</code>;
    }

    return part;
  });
}

function normalizeCodeLanguage(language: string): string {
  const normalized = language.trim().toLowerCase();
  if (normalized === 'ts' || normalized === 'tsx' || normalized === 'typescript') {
    return 'typescript';
  }
  if (normalized === 'js' || normalized === 'jsx' || normalized === 'javascript') {
    return 'javascript';
  }
  if (normalized === 'py' || normalized === 'python') {
    return 'python';
  }
  if (['json', 'html', 'css', 'yaml', 'yml', 'xml', 'bash', 'sh'].includes(normalized)) {
    return normalized === 'yml' ? 'yaml' : normalized;
  }

  return normalized;
}

function displayLanguage(language: string): string {
  switch (language) {
    case 'typescript':
      return 'TypeScript';
    case 'javascript':
      return 'JavaScript';
    case 'python':
      return 'Python';
    case 'json':
      return 'JSON';
    case 'html':
      return 'HTML';
    case 'css':
      return 'CSS';
    case 'yaml':
      return 'YAML';
    case 'bash':
    case 'sh':
      return 'Shell';
    default:
      return language || 'Code';
  }
}

export default App;

function ThemeIcon({ theme }: { theme: ThemeMode }) {
  if (theme === 'light') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path
          d="M14.5 4.5a7.5 7.5 0 1 0 5 13A8.5 8.5 0 0 1 14.5 4.5Z"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="4.25" fill="none" stroke="currentColor" strokeWidth="2.4" />
      <path
        d="M12 2.75v2.5M12 18.75v2.5M21.25 12h-2.5M5.25 12H2.75M18.55 5.45l-1.8 1.8M7.25 16.75l-1.8 1.8M18.55 18.55l-1.8-1.8M7.25 7.25l-1.8-1.8"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
    </svg>
  );
}

function SidebarToggleIcon({ collapsed }: { collapsed: boolean }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path
        d={collapsed ? 'M9 5l7 7-7 7' : 'M15 5l-7 7 7 7'}
        fill="none"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function CogIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M10.2 3.4h3.6l.5 2a6.9 6.9 0 0 1 1.5.9l1.9-.8 1.8 3.1-1.5 1.4c.1.4.1.8.1 1.2s0 .8-.1 1.2l1.5 1.4-1.8 3.1-1.9-.8c-.5.4-1 .7-1.5.9l-.5 2h-3.6l-.5-2a6.9 6.9 0 0 1-1.5-.9l-1.9.8-1.8-3.1 1.5-1.4a6 6 0 0 1 0-2.4L4.5 8.6l1.8-3.1 1.9.8c.5-.4 1-.7 1.5-.9l.5-2Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="12" cy="12" r="2.7" fill="none" stroke="currentColor" strokeWidth="1.8" />
    </svg>
  );
}
