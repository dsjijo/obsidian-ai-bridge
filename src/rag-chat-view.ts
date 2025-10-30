import { App, ItemView, Notice, MarkdownRenderer, setIcon } from 'obsidian';
import type { WorkspaceLeaf } from 'obsidian';
import { BridgeSettings } from './settings';
import { Indexer, Retriever } from './rag-core';

export const VIEW_TYPE_RAG_CHAT = 'ai-bridge-rag-chat';

type Turn = { role: 'user' | 'assistant'; content: string; citations?: string[]; createdAt?: number };
type Conversation = { id: string; title: string; turns: Turn[]; createdAt: number; updatedAt: number };
type RetrieverStats = ReturnType<Retriever['getStats']>;

export class RagChatView extends ItemView {
  private container!: HTMLElement;
  private convo!: Conversation;
  private indexer: Indexer;
  private retriever: Retriever;
  private styleEl?: HTMLStyleElement;
  private convos: Record<string, Conversation> = {};
  private currentConvoId: string | null = null;
  private historyListEl?: HTMLElement;
  private isAnswering = false;
  private sidebarCollapsed = false;
  private lastIndexRefresh = 0;
  private readonly indexRefreshCooldownMs = 60_000; // debounce incremental rebuilds
  private statTotalEl?: HTMLElement;
  private statIndexedEl?: HTMLElement;
  private statSkippedEl?: HTMLElement;
  private statSkippedWrap?: HTMLElement;
  private statusEl?: HTMLElement;
  private lastStats?: RetrieverStats;

  constructor(leaf: WorkspaceLeaf, private settings: BridgeSettings) {
    super(leaf);

    this.indexer = new Indexer(this.app, {
      include: settings.ragInclude!,
      exclude: settings.ragExclude!,
      chunk: settings.ragChunkSize!,
      overlap: settings.ragChunkOverlap!,
      embModel: settings.embeddingsModel!,
      apiKey: settings.geminiApiKey,
      baseUrl: settings.geminiBaseUrl,
      indexPath: settings.ragIndexPath!
    });

    this.retriever = new Retriever(this.app, settings.ragIndexPath!);
  }

  private formatIndexStatus(stats: RetrieverStats): string {
    if (!stats.totalChunks) return 'Index empty';
    const chunkPart = `${stats.totalChunks.toLocaleString()} chunks`;
    const filePart = stats.indexedFiles != null ? ` • ${stats.indexedFiles.toLocaleString()} indexed files` : '';
    const skippedPart = stats.skippedFiles ? ` • ${stats.skippedFiles.toLocaleString()} unindexed` : '';
    const updatedPart = stats.updatedAt ? ` • updated ${new Date(stats.updatedAt).toLocaleTimeString()}` : '';
    return `Indexed ${chunkPart}${filePart}${skippedPart}${updatedPart}`;
  }

  private buildSkippedTooltip(paths: string[]): string {
    if (!paths.length) return 'All included files indexed';
    const preview = paths.slice(0, 6).map(p => `• ${p}`).join('\n');
    const remaining = paths.length - Math.min(paths.length, 6);
    return remaining > 0
      ? `Unindexed files:\n${preview}\n• …and ${remaining} more`
      : `Unindexed files:\n${preview}`;
  }

  private updateStatsDisplay(stats: RetrieverStats) {
    this.lastStats = stats;
    const total = stats.totalFiles != null ? stats.totalFiles.toLocaleString() : '—';
    const indexed = stats.indexedFiles != null ? stats.indexedFiles.toLocaleString() : '—';
    const skipped = stats.skippedFiles != null ? stats.skippedFiles.toLocaleString() : '0';
    this.statTotalEl?.setText(total);
    this.statIndexedEl?.setText(indexed);
    this.statSkippedEl?.setText(skipped);
    if (this.statSkippedWrap) {
      const hasSkipped = (stats.skippedFiles ?? 0) > 0;
      if (hasSkipped) {
        this.statSkippedWrap.setAttr('data-clickable', 'true');
        this.statSkippedWrap.setAttr('role', 'button');
        this.statSkippedWrap.setAttr('tabindex', '0');
        this.statSkippedWrap.removeAttribute('aria-disabled');
        this.statSkippedWrap.setAttr('title', this.buildSkippedTooltip(stats.skippedPaths ?? []));
      } else {
        this.statSkippedWrap.removeAttribute('data-clickable');
        this.statSkippedWrap.removeAttribute('role');
        this.statSkippedWrap.setAttr('tabindex', '-1');
        this.statSkippedWrap.setAttr('aria-disabled', 'true');
        this.statSkippedWrap.setAttr('title', 'All included files indexed');
      }
    }
    if (this.statusEl) this.statusEl.setText(this.formatIndexStatus(stats));
  }

  private ensureStyles() {
    if (document.head.querySelector('#ai-bridge-rag-styles')) return;
    this.styleEl = document.head.createEl('style', { attr: { id: 'ai-bridge-rag-styles' } });
    this.styleEl.textContent = `
      .ai-rag-chat {
        height: 100%;
        width: 100%;
        min-height: 0;
        min-width: 0;
        background: var(--background-primary);
        color: var(--text-normal);
        display: flex;
      }
      .ai-rag-layout {
        display: grid;
        grid-template-columns: 280px 1fr;
        gap: 1rem;
        height: 100%;
        width: 100%;
        padding: 1.1rem;
        box-sizing: border-box;
      }
      .ai-rag-sidebar {
        display: flex;
        flex-direction: column;
        gap: 0.75rem;
        padding: 0.85rem;
        border-radius: 1rem;
        background: var(--background-secondary);
        box-shadow: var(--shadow-s);
        overflow: hidden;
      }
      .ai-rag-sidebar .header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.75rem;
      }
      .ai-rag-sidebar .header h4 {
        font-size: 0.95rem;
        font-weight: 600;
        margin: 0;
      }
      .ai-rag-sidebar .header .actions {
        display: flex;
        gap: 0.45rem;
      }
      .ai-rag-sidebar .header button {
        display: flex;
        align-items: center;
        gap: 0.35rem;
        font-size: 0.75rem;
        border: 1px solid var(--background-modifier-border);
        background: transparent;
        color: var(--text-normal);
        padding: 0.35rem 0.6rem;
        border-radius: 0.6rem;
        transition: background 120ms ease, border 120ms ease;
      }
      .ai-rag-sidebar .header button:hover {
        background: var(--background-modifier-hover);
        border-color: var(--interactive-accent);
        color: var(--interactive-accent);
      }
      .ai-rag-history-list {
        display: flex;
        flex-direction: column;
        gap: 0.35rem;
        overflow-y: auto;
        padding-right: 0.25rem;
        min-height: 0;
      }
      .ai-rag-convo-item {
        position: relative;
        display: grid;
        grid-template-columns: auto 1fr;
        gap: 0.6rem;
        align-items: center;
        padding: 0.55rem 0.7rem;
        border-radius: 0.85rem;
        cursor: pointer;
        background: transparent;
        border: 1px solid transparent;
        transition: background 160ms ease, border 160ms ease;
      }
      .ai-rag-convo-item:hover {
        background: var(--background-modifier-hover);
      }
      .ai-rag-convo-item.active {
        background: var(--background-modifier-hover);
        border-color: var(--interactive-accent);
      }
      .ai-rag-convo-icon {
        width: 1.9rem;
        height: 1.9rem;
        border-radius: 0.55rem;
        display: grid;
        place-items: center;
        background: var(--background-primary);
        color: var(--interactive-accent);
        box-shadow: var(--shadow-s);
      }
      .ai-rag-convo-item .title {
        font-weight: 600;
        font-size: 0.82rem;
        margin: 0;
        line-height: 1.2;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .ai-rag-convo-item .meta {
        font-size: 0.7rem;
        color: var(--text-muted);
      }
      .ai-rag-convo-item .meta + .meta {
        margin-top: 0.15rem;
      }
      .ai-rag-convo-item .meta-wrap {
        display: flex;
        flex-direction: column;
        gap: 0.15rem;
        min-width: 0;
      }
      .ai-rag-convo-delete {
        position: absolute;
        top: 0.25rem;
        right: 0.25rem;
        background: transparent;
        border: none;
        color: var(--text-muted);
        padding: 0.15rem;
        border-radius: 0.4rem;
      }
      .ai-rag-convo-delete:hover {
        color: var(--text-normal);
        background: var(--background-modifier-hover);
      }
      .ai-rag-main {
        display: flex;
        flex-direction: column;
        gap: 0.9rem;
        height: 100%;
        min-height: 0;
        min-width: 0;
      }
      .ai-rag-chat.collapsed .ai-rag-layout {
        grid-template-columns: 1fr;
      }
      .ai-rag-chat.collapsed .ai-rag-sidebar {
        display: none;
      }
      .ai-rag-chat.collapsed .ai-rag-header button.new-chat-main {
        display: inline-flex;
      }
      .ai-rag-header {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 0.85rem;
        padding: 0.85rem 1rem;
        border-radius: 1rem;
        background: var(--background-secondary);
        box-shadow: var(--shadow-s);
      }
      .ai-rag-header-left {
        display: flex;
        align-items: center;
        gap: 0.65rem;
        flex: 1 1 auto;
        min-width: 0;
      }
      .ai-rag-title-stack {
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
        flex: 1 1 auto;
        min-width: 0;
      }
      .ai-rag-title {
        flex: 1;
        border: none;
        background: transparent;
        color: inherit;
        font-size: 1.05rem;
        font-weight: 600;
        min-width: 0;
      }
      .ai-rag-title:focus {
        outline: none;
        border-bottom: 1px solid var(--interactive-accent);
      }
      .ai-rag-status {
        font-size: 0.75rem;
        color: var(--text-muted);
        min-width: 0;
      }
      .ai-rag-header button {
        border: 1px solid var(--background-modifier-border);
        background: transparent;
        color: var(--text-normal);
        padding: 0.3rem 0.8rem;
        border-radius: 0.65rem;
        transition: background 120ms ease, border 120ms ease, color 120ms ease;
      }
      .ai-rag-header button:hover {
        border-color: var(--interactive-accent);
        color: var(--interactive-accent);
        background: var(--background-modifier-hover);
      }
      .ai-rag-header button.ai-rag-toggle {
        padding: 0.35rem;
        width: 2.3rem;
        height: 2.3rem;
        display: grid;
        place-items: center;
      }
      .ai-rag-header button.new-chat-main {
        display: none;
        align-items: center;
        gap: 0.35rem;
      }
      .ai-rag-header-right {
        display: flex;
        align-items: center;
        gap: 0.85rem;
        flex-wrap: wrap;
        justify-content: flex-end;
        min-width: 0;
      }
      .ai-rag-header-stats {
        display: flex;
        align-items: center;
        gap: 0.85rem;
        flex-wrap: wrap;
      }
      .ai-rag-header-stat {
        display: flex;
        flex-direction: column;
        font-size: 0.72rem;
        color: var(--text-muted);
        min-width: 4.5rem;
      }
      .ai-rag-header-stat strong {
        font-size: 0.95rem;
        color: var(--text-normal);
        font-variant-numeric: tabular-nums;
      }
      .ai-rag-header-stat[data-clickable="true"] {
        cursor: pointer;
        text-decoration: underline dotted;
        text-underline-offset: 0.2rem;
      }
      .ai-rag-header-stat[data-clickable="true"]:focus-visible {
        outline: 2px solid var(--interactive-accent);
        outline-offset: 2px;
      }
      .ai-rag-history {
        flex: 1;
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: 1.1rem;
        padding: 0 0.5rem 0.5rem 0.5rem;
        min-width: 0;
      }
      .ai-rag-turn {
        display: flex;
        width: 100%;
      }
      .ai-rag-turn-inner {
        display: grid;
        grid-template-columns: auto 1fr;
        gap: 0.75rem;
        width: 100%;
        max-width: min(70ch, 100%);
      }
      .ai-rag-turn.assistant .ai-rag-turn-inner {
        justify-items: start;
      }
      .ai-rag-turn.user {
        justify-content: flex-end;
      }
      .ai-rag-turn.user .ai-rag-turn-inner {
        justify-items: end;
      }
      .ai-rag-turn-avatar {
        width: 2.4rem;
        height: 2.4rem;
        border-radius: 0.75rem;
        background: var(--background-secondary);
        display: grid;
        place-items: center;
        font-size: 0.95rem;
        font-weight: 600;
        color: var(--interactive-accent);
        box-shadow: var(--shadow-s);
      }
      .ai-rag-turn-avatar[data-role="assistant"] {
        background: var(--interactive-accent);
        color: var(--text-on-accent);
      }
      .ai-rag-turn.user .ai-rag-turn-avatar {
        order: 2;
      }
      .ai-rag-turn-body {
        display: flex;
        flex-direction: column;
        gap: 0.6rem;
      }
      .ai-rag-turn-meta {
        display: flex;
        align-items: baseline;
        gap: 0.5rem;
        font-size: 0.75rem;
        color: var(--text-muted);
      }
      .ai-rag-turn-meta .role {
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.04rem;
        font-size: 0.72rem;
      }
      .ai-rag-turn .bubble {
        width: 100%;
        border-radius: 1rem;
        padding: 0.95rem 1.1rem;
        box-shadow: var(--shadow-l);
        background: var(--background-secondary);
        backdrop-filter: blur(6px);
        line-height: 1.55;
        user-select: text;
        cursor: text;
        word-break: break-word;
      }
      .ai-rag-turn.user .bubble {
        background: var(--background-primary);
        color: var(--text-normal);
        border: 1px solid var(--background-modifier-border);
        border-bottom-right-radius: 0.45rem;
        white-space: pre-wrap;
        box-shadow: var(--shadow-s);
      }
      .ai-rag-turn.assistant .bubble {
        border-bottom-left-radius: 0.45rem;
      }
      .ai-rag-turn .citations {
        margin-top: 0.6rem;
        font-size: 0.8rem;
        display: flex;
        flex-wrap: wrap;
        gap: 0.5rem;
      }
      .ai-rag-turn-actions {
        display: flex;
        align-items: center;
        gap: 0.4rem;
      }
      .ai-rag-turn-actions button {
        border: none;
        background: transparent;
        color: var(--text-muted);
        padding: 0.25rem 0.35rem;
        border-radius: 0.5rem;
        display: grid;
        place-items: center;
      }
      .ai-rag-turn-actions button:hover {
        color: var(--interactive-accent);
        background: var(--background-modifier-hover);
      }
      .ai-rag-turn.typing .bubble {
        display: inline-flex;
        gap: 0.35rem;
        align-items: center;
      }
      .ai-rag-typing-dot {
        width: 0.5rem;
        height: 0.5rem;
        border-radius: 50%;
        background: var(--text-muted);
        opacity: 0.4;
        animation: ai-rag-bounce 1.4s infinite ease-in-out;
      }
      .ai-rag-typing-dot:nth-child(2) { animation-delay: 0.2s; }
      .ai-rag-typing-dot:nth-child(3) { animation-delay: 0.4s; }
      @keyframes ai-rag-bounce {
        0%, 80%, 100% { transform: scale(0.6); opacity: 0.25; }
        40% { transform: scale(1); opacity: 0.75; }
      }
      .ai-rag-input-shell {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
        padding: 0.75rem 1rem 1rem;
        background: var(--background-secondary);
        border-radius: 1rem;
        box-shadow: var(--shadow-s);
      }
      .ai-rag-input-control {
        position: relative;
        display: grid;
        grid-template-columns: auto 1fr auto;
        align-items: center;
        gap: 0.75rem;
        border: 1px solid var(--background-modifier-border);
        border-radius: 0.9rem;
        padding: 0.6rem 0.75rem;
        background: var(--background-primary);
      }
      .ai-rag-input-control textarea {
        width: 100%;
        border: none;
        background: transparent;
        color: inherit;
        resize: vertical;
        min-height: 2.2rem;
        max-height: 10rem;
        font-size: 0.95rem;
        line-height: 1.5;
      }
      .ai-rag-input-control textarea:focus {
        outline: none;
      }
      .ai-rag-input-attach,
      .ai-rag-input-send {
        width: 2.35rem;
        height: 2.35rem;
        border-radius: 0.7rem;
        display: grid;
        place-items: center;
        border: none;
        background: transparent;
        color: var(--text-muted);
        transition: background 120ms ease, color 120ms ease;
      }
      .ai-rag-input-attach:hover,
      .ai-rag-input-send:hover {
        color: var(--interactive-accent);
        background: var(--background-modifier-hover);
      }
      .ai-rag-input-send {
        background: var(--interactive-accent);
        color: var(--text-on-accent);
      }
      .ai-rag-input-send[disabled] {
        opacity: 0.6;
        cursor: not-allowed;
      }
      .ai-rag-input-disclaimer {
        text-align: center;
        font-size: 0.72rem;
        color: var(--text-muted);
      }
      .ai-rag-hidden {
        display: none !important;
      }
      @media (max-width: 960px) {
        .ai-rag-layout {
          grid-template-columns: 1fr;
          grid-template-rows: auto 1fr;
        }
        .ai-rag-sidebar {
          order: -1;
          flex-direction: column;
          max-height: 35vh;
          overflow-y: auto;
        }
        .ai-rag-header button.new-chat-main {
          display: inline-flex;
        }
        .ai-rag-chat.collapsed .ai-rag-sidebar {
          display: none;
        }
      }
      @media (max-width: 640px) {
        .ai-rag-header {
          padding: 0.75rem;
        }
        .ai-rag-input-shell {
          padding: 0.6rem 0.75rem 0.85rem;
        }
        .ai-rag-turn-inner {
          gap: 0.6rem;
        }
        .ai-rag-turn-avatar {
          width: 2.1rem;
          height: 2.1rem;
          border-radius: 0.65rem;
          font-size: 0.85rem;
        }
      }
    `;
  }

  getViewType() { return VIEW_TYPE_RAG_CHAT; }
  getDisplayText() { return 'AI Bridge – RAG Chat'; }
  getIcon() { return 'message-square'; }

  async onOpen() {
    this.ensureStyles();
    const root = this.contentEl.createDiv({ cls: 'ai-rag-chat' });
    this.container = root;
    const layout = root.createDiv({ cls: 'ai-rag-layout' });
    const sidebar = layout.createDiv({ cls: 'ai-rag-sidebar' });
    const main = layout.createDiv({ cls: 'ai-rag-main' });

    await this.loadConvos();

  const sidebarHeader = sidebar.createDiv({ cls: 'header' });
  sidebarHeader.createEl('h4', { text: 'History' });
  const headerActions = sidebarHeader.createDiv({ cls: 'actions' });
  const newBtn = headerActions.createEl('button');
    setIcon(newBtn, 'plus');
    newBtn.createSpan({ text: 'New chat' });
    this.historyListEl = sidebar.createDiv({ cls: 'ai-rag-history-list' });

    const header = main.createDiv({ cls: 'ai-rag-header' });
    const headerLeft = header.createDiv({ cls: 'ai-rag-header-left' });
    const toggleBtn = headerLeft.createEl('button', { cls: 'ai-rag-toggle', attr: { 'aria-label': 'Hide history' } });
    setIcon(toggleBtn, 'chevron-left');
    const titleStack = headerLeft.createDiv({ cls: 'ai-rag-title-stack' });
    const titleInput = titleStack.createEl('input', { cls: 'ai-rag-title', attr: { placeholder: 'Chat title' } });
    const status = titleStack.createSpan({ cls: 'ai-rag-status', text: '' });
    this.statusEl = status;

    const headerRight = header.createDiv({ cls: 'ai-rag-header-right' });
    const newBtnMain = headerRight.createEl('button', { cls: 'new-chat-main' });
    setIcon(newBtnMain, 'plus');
    newBtnMain.createSpan({ text: 'New chat' });

    const statsWrap = headerRight.createDiv({ cls: 'ai-rag-header-stats' });
    const totalStat = statsWrap.createDiv({ cls: 'ai-rag-header-stat' });
    this.statTotalEl = totalStat.createEl('strong', { text: '—' });
    totalStat.createSpan({ text: 'Total' });

    const indexedStat = statsWrap.createDiv({ cls: 'ai-rag-header-stat' });
    this.statIndexedEl = indexedStat.createEl('strong', { text: '—' });
    indexedStat.createSpan({ text: 'Indexed' });

    const skippedStat = statsWrap.createDiv({ cls: 'ai-rag-header-stat' });
    this.statSkippedEl = skippedStat.createEl('strong', { text: '0' });
    skippedStat.createSpan({ text: 'Unindexed' });
    this.statSkippedWrap = skippedStat;
    skippedStat.setAttr('tabindex', '-1');
    skippedStat.onclick = () => {
      const skipped = this.lastStats?.skippedPaths || [];
      if (!skipped.length) return;
      new Notice(this.buildSkippedTooltip(skipped), 8000);
    };
    skippedStat.onkeydown = (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        if (!this.lastStats?.skippedPaths?.length) return;
        ev.preventDefault();
        skippedStat.click();
      }
    };

    const reindexBtn = headerRight.createEl('button', { text: 'Reindex' });

  const history = main.createDiv({ cls: 'ai-rag-history' });
  const inputShell = main.createDiv({ cls: 'ai-rag-input-shell' });
  const inputControl = inputShell.createDiv({ cls: 'ai-rag-input-control' });
  const attachBtn = inputControl.createEl('button', { cls: 'ai-rag-input-attach', attr: { 'aria-label': 'Attach context' } });
  setIcon(attachBtn, 'paperclip');
  const ta = inputControl.createEl('textarea', { attr: { rows: 3, placeholder: 'Ask a question… (Ctrl/Cmd+Enter to send)' } });
  const send = inputControl.createEl('button', { cls: 'ai-rag-input-send', attr: { 'aria-label': 'Send message' } });
  setIcon(send, 'send');
  inputShell.createSpan({ cls: 'ai-rag-input-disclaimer', text: 'AI can make mistakes. Review important details.' });

    reindexBtn.onclick = async () => {
      const n = new Notice('Reindexing vault…', 0);
      try {
        await this.indexer.rebuild();
        await this.retriever.reload();
        const s = this.retriever.getStats();
        this.updateStatsDisplay(s);
        this.lastIndexRefresh = s.updatedAt ?? Date.now();
        new Notice(`Index rebuilt (${s.totalChunks.toLocaleString()} chunks).`);
      } catch (e: any) {
        new Notice(e.message || String(e));
      } finally {
        n.hide();
      }
    };

    await this.retriever.reload();
    const stats0 = this.retriever.getStats();
    this.updateStatsDisplay(stats0);
    if (stats0.totalChunks === 0) {
      new Notice('RAG index empty. Click Reindex first.');
    }
    this.lastIndexRefresh = stats0.updatedAt || 0;

    const updateTitleInput = () => {
      titleInput.value = this.convo.title || 'New chat';
    };

    updateTitleInput();

    const applySidebarState = () => {
      this.container.toggleClass('collapsed', this.sidebarCollapsed);
      setIcon(toggleBtn, this.sidebarCollapsed ? 'chevron-right' : 'chevron-left');
      toggleBtn.setAttr('aria-label', this.sidebarCollapsed ? 'Show history' : 'Hide history');
      toggleBtn.setAttr('title', this.sidebarCollapsed ? 'Show history' : 'Hide history');
      newBtn.toggleClass('ai-rag-hidden', this.sidebarCollapsed);
      newBtnMain.toggleClass('ai-rag-hidden', !this.sidebarCollapsed);
    };

    applySidebarState();

    const renderSidebar = async () => {
      if (!this.historyListEl) return;
      this.historyListEl.empty();
      const ordered = Object.values(this.convos).sort((a, b) => b.updatedAt - a.updatedAt);
      for (const convo of ordered) {
        const item = this.historyListEl.createDiv({ cls: `ai-rag-convo-item${convo.id === this.currentConvoId ? ' active' : ''}` });
        const icon = item.createDiv({ cls: 'ai-rag-convo-icon' });
        setIcon(icon, 'message-circle');
        const metaWrap = item.createDiv({ cls: 'meta-wrap' });
        metaWrap.createDiv({ cls: 'title', text: convo.title || 'New chat' });
        metaWrap.createDiv({ cls: 'meta', text: new Date(convo.updatedAt).toLocaleString() });
        const del = item.createEl('button', { cls: 'ai-rag-convo-delete' });
        setIcon(del, 'trash-2');
        del.onclick = async (ev) => {
          ev.stopPropagation();
          await this.deleteConvo(convo.id);
          await renderSidebar();
          await renderTurns();
        };
        item.onclick = async () => {
          if (convo.id === this.currentConvoId) return;
          await this.setActiveConvo(convo.id);
          updateTitleInput();
          await renderSidebar();
          await renderTurns();
        };
      }
    };

    const renderTurns = async () => {
      history.empty();
      const formatTime = (turn: Turn): string => {
        const ts = turn.createdAt;
        if (!ts) return '';
        try {
          return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        } catch {
          return '';
        }
      };

      for (const t of this.convo.turns) {
        const row = history.createDiv({ cls: `ai-rag-turn ${t.role}` });
        const inner = row.createDiv({ cls: 'ai-rag-turn-inner' });
        const avatar = inner.createDiv({ cls: 'ai-rag-turn-avatar', attr: { 'data-role': t.role } });
        avatar.setText(t.role === 'assistant' ? 'AI' : 'You');

        const body = inner.createDiv({ cls: 'ai-rag-turn-body' });
        const meta = body.createDiv({ cls: 'ai-rag-turn-meta' });
        meta.createSpan({ cls: 'role', text: t.role === 'assistant' ? 'Assistant' : 'You' });
        const time = formatTime(t);
        if (time) meta.createSpan({ text: time });

        const bubble = body.createDiv({ cls: 'bubble' });
        if (t.role === 'assistant') {
          await MarkdownRenderer.render(this.app, t.content, bubble, '/', this);
          if (t.citations?.length) {
            const cites = bubble.createDiv({ cls: 'citations' });
            cites.createEl('div', { text: 'Sources:' });
            for (const link of t.citations) {
              const a = cites.createEl('a', { cls: 'internal-link', text: link });
              a.setAttr('data-href', link.replace(/^\[\[|\]\]$/g, ''));
              a.onclick = (ev) => {
                ev.preventDefault();
                const target = a.getAttr('data-href')!;
                const [path, hash] = target.split('#');
                this.app.workspace.openLinkText(path, '/', false, { eState: { line: 0, subpath: hash, scroll: true } });
              };
            }
          }

          const actions = body.createDiv({ cls: 'ai-rag-turn-actions' });
          const copyBtn = actions.createEl('button', { attr: { 'aria-label': 'Copy response' } });
          setIcon(copyBtn, 'copy');
          copyBtn.onclick = async () => {
            if (navigator?.clipboard?.writeText) {
              try {
                await navigator.clipboard.writeText(t.content);
                new Notice('Response copied to clipboard');
              } catch {
                new Notice('Copy failed.');
              }
            } else {
              new Notice('Clipboard unavailable');
            }
          };
        } else {
          bubble.setText(t.content);
        }
      }

      if (this.isAnswering) {
        const row = history.createDiv({ cls: 'ai-rag-turn assistant typing' });
        const inner = row.createDiv({ cls: 'ai-rag-turn-inner' });
        const avatar = inner.createDiv({ cls: 'ai-rag-turn-avatar', attr: { 'data-role': 'assistant' } });
        avatar.setText('AI');
        const body = inner.createDiv({ cls: 'ai-rag-turn-body' });
        const meta = body.createDiv({ cls: 'ai-rag-turn-meta' });
        meta.createSpan({ cls: 'role', text: 'Assistant' });
        const bubble = body.createDiv({ cls: 'bubble' });
        bubble.createSpan({ cls: 'ai-rag-typing-dot' });
        bubble.createSpan({ cls: 'ai-rag-typing-dot' });
        bubble.createSpan({ cls: 'ai-rag-typing-dot' });
      }

      history.scrollTo(0, history.scrollHeight);
    };

    const startNewChat = async () => {
      const convo = this.createConvo();
      this.convos[convo.id] = convo;
      await this.setActiveConvo(convo.id);
      updateTitleInput();
      await renderSidebar();
      await renderTurns();
      if (this.sidebarCollapsed) {
        ta.focus();
      }
    };

    toggleBtn.onclick = async () => {
      this.sidebarCollapsed = !this.sidebarCollapsed;
      applySidebarState();
      await this.saveState();
    };

    newBtn.onclick = startNewChat;
    newBtnMain.onclick = startNewChat;
    attachBtn.onclick = () => new Notice('Attachment support coming soon.');

    const ask = async (q: string) => {
      if (!q.trim()) return;
      ta.setAttr('disabled', 'true');
      send.setAttr('disabled', 'true');

    this.convo.turns.push({ role: 'user', content: q, createdAt: Date.now() });
      const userCount = this.convo.turns.filter(t => t.role === 'user').length;
      if (userCount === 1 || !this.convo.title || this.convo.title === 'New chat') {
        this.convo.title = this.deriveTitle(q);
        updateTitleInput();
      }
      await this.persist();
      await renderTurns();
      await renderSidebar();

      try {
        this.isAnswering = true;
        await renderTurns();
        await renderSidebar();

        const now = Date.now();
        if (now - this.lastIndexRefresh > this.indexRefreshCooldownMs) {
          await this.indexer.incremental();
          this.lastIndexRefresh = Date.now();
        }
        await this.retriever.reload();
        const refreshedStats = this.retriever.getStats();
        this.updateStatsDisplay(refreshedStats);
        if (refreshedStats.updatedAt) this.lastIndexRefresh = refreshedStats.updatedAt;

        const root = (this.settings.geminiBaseUrl?.replace(/\/$/, '')) || 'https://generativelanguage.googleapis.com';
        const embUrl = `${root}/v1beta/models/${encodeURIComponent(this.settings.embeddingsModel!)}:embedContent?key=${encodeURIComponent(this.settings.geminiApiKey)}`;
        const embRes = await fetch(embUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ content: { parts: [{ text: q }] } })
        });
        if (!embRes.ok) throw new Error(`Embedding error: ${embRes.status} ${embRes.statusText}`);
        const emb = await embRes.json();
        const qv: number[] = emb?.embedding?.values || [];

        const topk = await this.retriever.topK(qv, this.settings.ragTopK!);
        if (!topk.length) throw new Error('No relevant chunks found. Try Reindex.');

        let ctx = '';
        const links: string[] = [];
        for (const c of topk) {
          const tag = `[[${c.path}${c.heading ? `#${c.heading}` : ''}]]`;
          const chunk = `${tag}\n${c.text.trim()}`;
          if (ctx.length + chunk.length > (this.settings.ragMaxContextChars!)) break;
          ctx += (ctx ? '\n\n---\n\n' : '') + chunk;
          links.push(tag);
        }

        const recent = this.convo.turns.slice(-Math.max(2, Math.min(this.settings.ragHistoryLimit!, this.convo.turns.length)));
        const historyText = recent.map(t => `${t.role.toUpperCase()}: ${t.content}`).join('\n\n');

        const sys = (this.settings.systemPrompt || '').trim();
        const prompt = [
          sys ? `SYSTEM:\n${sys}` : '',
          `You are a helpful assistant. Answer using ONLY the CONTEXT below. If unsure, say so briefly.`,
          `Return strict JSON: {"content":"<markdown>","metadata":{"links":["[[path#heading]]", ...]}}`,
          `QUESTION:\n${q}`,
          historyText ? `HISTORY:\n${historyText}` : '',
          `CONTEXT:\n${ctx}`
        ].filter(Boolean).join('\n\n');

        const genUrl = `${root}/v1beta/models/${encodeURIComponent(this.settings.model)}:generateContent?key=${encodeURIComponent(this.settings.geminiApiKey)}`;
        const res = await fetch(genUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            generationConfig: { temperature: 0.1, response_mime_type: 'application/json' }
          })
        });
        if (!res.ok) throw new Error(`Gemini error: ${res.status} ${res.statusText}`);
        const data = await res.json();
        const text = ((data?.candidates?.[0]?.content?.parts) || []).map((p: any) => p?.text || '').join('\n');

        let parsed: { content?: string; metadata?: { links?: string[] } } = {};
        try { parsed = JSON.parse(text); }
        catch {
          const m = text.match(/\{[\s\S]*\}/); if (m) parsed = JSON.parse(m[0]);
        }
    const answer = parsed?.content || 'Sorry, I could not parse the model output.';
    const cites = (parsed?.metadata?.links || links).filter(Boolean);

    this.convo.turns.push({ role: 'assistant', content: answer, citations: cites, createdAt: Date.now() });
        await this.persist();
        this.isAnswering = false;
        await renderTurns();
        await renderSidebar();
      } catch (e: any) {
        new Notice(e.message || String(e));
      } finally {
        this.isAnswering = false;
        await renderTurns();
        ta.removeAttribute('disabled');
        send.removeAttribute('disabled');
        ta.value = '';
        ta.focus();
      }
    };

    send.onclick = () => ask(ta.value);
    ta.onkeydown = (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) ask(ta.value);
    };

    await renderSidebar();
    await renderTurns();

    const commitTitle = async () => {
      const trimmed = titleInput.value.trim();
      this.convo.title = trimmed || 'New chat';
      await this.persist();
      updateTitleInput();
      await renderSidebar();
    };

    titleInput.onblur = () => { commitTitle(); };
    titleInput.onkeydown = (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        titleInput.blur();
      }
    };
  }

  async onClose() {
    this.contentEl.empty();
    this.styleEl?.remove();
    this.styleEl = undefined;
  }

  // ----------------- persistence -----------------
  private async loadConvos() {
    const plugin: any = (this.app as any).plugins.getPlugin('obsidian-ai-bridge');
    const data = (await plugin?.loadData()) || {};
    this.convos = data.convos || {};
    this.sidebarCollapsed = Boolean(data.sidebarCollapsed);

    for (const convo of Object.values(this.convos)) {
      const fallback = convo.updatedAt || convo.createdAt || Date.now();
      convo.turns = convo.turns.map(t => ({ ...t, createdAt: t.createdAt ?? fallback }));
    }

    if (!Object.keys(this.convos).length) {
      const convo = this.createConvo();
      this.convos[convo.id] = convo;
      this.currentConvoId = convo.id;
      this.convo = convo;
      await this.saveState();
      return;
    }

    const candidateId = data.currentConvoId && this.convos[data.currentConvoId]
      ? data.currentConvoId
      : Object.values(this.convos).sort((a, b) => b.updatedAt - a.updatedAt)[0].id;
    this.currentConvoId = candidateId;
    this.convo = this.convos[candidateId];
  }

  private createConvo(title = 'New chat'): Conversation {
    const now = Date.now();
    return {
      id: `${now}-${Math.random().toString(36).slice(2, 8)}`,
      title,
      turns: [],
      createdAt: now,
      updatedAt: now
    };
  }

  private deriveTitle(text: string) {
    const trimmed = text.trim().replace(/\s+/g, ' ');
    if (!trimmed.length) return 'New chat';
    return trimmed.length > 48 ? `${trimmed.slice(0, 48)}…` : trimmed;
  }

  private async setActiveConvo(id: string) {
    if (!this.convos[id]) return;
    this.currentConvoId = id;
    this.convo = this.convos[id];
    await this.saveState();
  }

  private async deleteConvo(id: string) {
    if (!this.convos[id]) return;
    delete this.convos[id];

    if (!Object.keys(this.convos).length) {
      const convo = this.createConvo();
      this.convos[convo.id] = convo;
    }

    if (!this.currentConvoId || this.currentConvoId === id || !this.convos[this.currentConvoId]) {
      const next = Object.values(this.convos).sort((a, b) => b.updatedAt - a.updatedAt)[0];
      this.currentConvoId = next.id;
      this.convo = this.convos[next.id];
    }

    await this.saveState();
  }

  private async saveState() {
    const plugin: any = (this.app as any).plugins.getPlugin('obsidian-ai-bridge');
    await plugin?.saveData({ currentConvoId: this.currentConvoId, convos: this.convos, sidebarCollapsed: this.sidebarCollapsed });
  }

  private async persist() {
    this.convo.updatedAt = Date.now();
    this.convos[this.convo.id] = this.convo;
    await this.saveState();
  }
}
