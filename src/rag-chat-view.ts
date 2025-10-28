import { App, ItemView, Notice, MarkdownRenderer, setIcon } from 'obsidian';
import type { WorkspaceLeaf } from 'obsidian';
import { BridgeSettings } from './settings';
import { Indexer, Retriever } from './rag-core';

export const VIEW_TYPE_RAG_CHAT = 'ai-bridge-rag-chat';

type Turn = { role: 'user' | 'assistant', content: string, citations?: string[] };
type Conversation = { id: string; title: string; turns: Turn[]; createdAt: number; updatedAt: number };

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
  private lastIndexRefresh = 0;
  private readonly indexRefreshCooldownMs = 60_000; // debounce incremental rebuilds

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
  private ensureStyles() {
    if (document.head.querySelector('#ai-bridge-rag-styles')) return;
    this.styleEl = document.head.createEl('style', { attr: { id: 'ai-bridge-rag-styles' } });
    this.styleEl.textContent = `
      .ai-rag-chat {
        height: 100%;
        box-sizing: border-box;
      }
      .ai-rag-layout {
        display: grid;
        grid-template-columns: 240px 1fr;
        gap: 1rem;
        height: 100%;
        padding: 1rem;
        box-sizing: border-box;
      }
      .ai-rag-sidebar {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
        border-right: 1px solid var(--background-modifier-border);
        padding-right: 0.5rem;
        overflow-y: auto;
      }
      .ai-rag-sidebar .header {
        display: flex;
        align-items: center;
        justify-content: space-between;
      }
      .ai-rag-sidebar .header button {
        display: flex;
        align-items: center;
        gap: 0.25rem;
        font-size: 0.75rem;
        border: 1px solid var(--interactive-accent);
        background: transparent;
        color: var(--interactive-accent);
        padding: 0.25rem 0.5rem;
        border-radius: 0.5rem;
      }
      .ai-rag-history-list {
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
      }
      .ai-rag-convo-item {
        position: relative;
        padding: 0.5rem 0.75rem;
        border-radius: 0.5rem;
        cursor: pointer;
        background: var(--background-secondary);
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
      }
      .ai-rag-convo-item.active {
        outline: 2px solid var(--interactive-accent);
      }
      .ai-rag-convo-item .title {
        font-weight: 600;
        font-size: 0.85rem;
      }
      .ai-rag-convo-item .meta {
        font-size: 0.7rem;
        color: var(--text-muted);
      }
      .ai-rag-convo-delete {
        position: absolute;
        top: 0.35rem;
        right: 0.35rem;
        background: transparent;
        border: none;
        color: var(--text-muted);
        padding: 0;
      }
      .ai-rag-main {
        display: flex;
        flex-direction: column;
        gap: 0.75rem;
        height: 100%;
      }
      .ai-rag-header {
        display: flex;
        align-items: center;
        gap: 0.75rem;
      }
      .ai-rag-title {
        flex: 1;
        border: none;
        background: transparent;
        color: inherit;
        font-size: 1rem;
        font-weight: 600;
      }
      .ai-rag-title:focus {
        outline: none;
        border-bottom: 1px solid var(--interactive-accent);
      }
      .ai-rag-status {
        margin-left: auto;
        font-size: 0.8rem;
        color: var(--text-muted);
      }
      .ai-rag-header button {
        border: 1px solid var(--interactive-accent);
        background: transparent;
        color: var(--interactive-accent);
        padding: 0.25rem 0.75rem;
        border-radius: 0.5rem;
      }
      .ai-rag-history {
        flex: 1;
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: 0.75rem;
        padding-right: 0.25rem;
      }
      .ai-rag-history .turn {
        display: flex;
      }
      .ai-rag-history .turn.user {
        justify-content: flex-end;
      }
      .ai-rag-history .turn.assistant {
        justify-content: flex-start;
      }
      .ai-rag-history .turn .bubble {
        max-width: min(70ch, 80%);
        padding: 0.75rem 1rem;
        border-radius: 1rem;
        box-shadow: var(--shadow-l);
        background: var(--background-secondary);
        color: var(--text-normal);
        user-select: text;
        cursor: text;
      }
      .ai-rag-history .turn.user .bubble {
        background: var(--interactive-accent);
        color: var(--text-on-accent);
        border-bottom-right-radius: 0.3rem;
      }
      .ai-rag-history .turn.assistant .bubble {
        border-bottom-left-radius: 0.3rem;
      }
      .ai-rag-history .turn .citations {
        margin-top: 0.75rem;
        font-size: 0.85rem;
        display: flex;
        flex-wrap: wrap;
        gap: 0.5rem;
      }
      .ai-rag-history .turn.typing .bubble {
        display: inline-flex;
        gap: 0.35rem;
        align-items: center;
      }
      .ai-rag-typing-dot {
        width: 0.45rem;
        height: 0.45rem;
        border-radius: 50%;
        background: var(--text-muted);
        opacity: 0.4;
        animation: ai-rag-bounce 1.4s infinite ease-in-out;
      }
      .ai-rag-typing-dot:nth-child(2) { animation-delay: 0.2s; }
      .ai-rag-typing-dot:nth-child(3) { animation-delay: 0.4s; }
      @keyframes ai-rag-bounce {
        0%, 80%, 100% { transform: scale(0.6); opacity: 0.3; }
        40% { transform: scale(1); opacity: 0.7; }
      }
      .ai-rag-input {
        display: flex;
        gap: 0.5rem;
        align-items: flex-end;
        border: 1px solid var(--background-modifier-border);
        border-radius: 0.75rem;
        padding: 0.75rem;
        background: var(--background-primary);
      }
      .ai-rag-input textarea {
        flex: 1;
        border: none;
        resize: vertical;
        background: transparent;
        color: inherit;
        font-size: 0.95rem;
        line-height: 1.4;
      }
      .ai-rag-input textarea:focus {
        outline: none;
      }
      .ai-rag-input button {
        width: 2.6rem;
        height: 2.6rem;
        border-radius: 999px;
        display: grid;
        place-items: center;
        background: var(--interactive-accent);
        color: var(--text-on-accent);
        border: none;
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
    const newBtn = sidebarHeader.createEl('button');
    setIcon(newBtn, 'plus');
    newBtn.createSpan({ text: 'New chat' });
    this.historyListEl = sidebar.createDiv({ cls: 'ai-rag-history-list' });

  const header = main.createDiv({ cls: 'ai-rag-header' });
  const titleInput = header.createEl('input', { cls: 'ai-rag-title', attr: { placeholder: 'Chat title' } });
  const status = header.createEl('span', { cls: 'ai-rag-status', text: '' });
  const reindexBtn = header.createEl('button', { text: 'Reindex' });

    const history = main.createDiv({ cls: 'ai-rag-history' });
    const inputWrap = main.createDiv({ cls: 'ai-rag-input' });
    const ta = inputWrap.createEl('textarea', { attr: { rows: 3, placeholder: 'Ask a question… (Ctrl/Cmd+Enter to send)' } });
    const send = inputWrap.createEl('button');
    setIcon(send, 'send');

    reindexBtn.onclick = async () => {
      const n = new Notice('Reindexing vault…', 0);
      try {
        await this.indexer.rebuild();
        await this.retriever.reload();
        const s = this.retriever.getStats();
        status.setText(`Indexed ${s.totalChunks} chunks • updated ${new Date(s.updatedAt).toLocaleTimeString()}`);
        this.lastIndexRefresh = Date.now();
        new Notice(`Index rebuilt (${s.totalChunks} chunks).`);
      } catch (e: any) {
        new Notice(e.message || String(e));
      } finally {
        n.hide();
      }
    };

    await this.retriever.reload();
    const stats0 = this.retriever.getStats();
    if (stats0.totalChunks === 0) {
      new Notice('RAG index empty. Click Reindex first.');
      status.setText('Index empty');
    } else {
      status.setText(`Indexed ${stats0.totalChunks} chunks • updated ${new Date(stats0.updatedAt).toLocaleTimeString()}`);
    }
    this.lastIndexRefresh = stats0.updatedAt || 0;

    const updateTitleInput = () => {
      titleInput.value = this.convo.title || 'New chat';
    };

    updateTitleInput();

    const renderSidebar = async () => {
      if (!this.historyListEl) return;
      this.historyListEl.empty();
      const ordered = Object.values(this.convos).sort((a, b) => b.updatedAt - a.updatedAt);
      for (const convo of ordered) {
        const item = this.historyListEl.createDiv({ cls: `ai-rag-convo-item${convo.id === this.currentConvoId ? ' active' : ''}` });
        item.createDiv({ cls: 'title', text: convo.title || 'New chat' });
        item.createDiv({ cls: 'meta', text: new Date(convo.updatedAt).toLocaleString() });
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
      for (const t of this.convo.turns) {
        const row = history.createDiv({ cls: `turn ${t.role}` });
        const bubble = row.createDiv({ cls: 'bubble' });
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
        } else {
          bubble.createEl('pre', { text: t.content, cls: 'user-msg' });
        }
      }
      if (this.isAnswering) {
        const row = history.createDiv({ cls: 'turn assistant typing' });
        const bubble = row.createDiv({ cls: 'bubble' });
        bubble.createSpan({ cls: 'ai-rag-typing-dot' });
        bubble.createSpan({ cls: 'ai-rag-typing-dot' });
        bubble.createSpan({ cls: 'ai-rag-typing-dot' });
      }
      history.scrollTo(0, history.scrollHeight);
    };

    newBtn.onclick = async () => {
      const convo = this.createConvo();
      this.convos[convo.id] = convo;
      await this.setActiveConvo(convo.id);
      updateTitleInput();
      await renderSidebar();
      await renderTurns();
    };

    const ask = async (q: string) => {
      if (!q.trim()) return;
      ta.setAttr('disabled', 'true');
      send.setAttr('disabled', 'true');

      this.convo.turns.push({ role: 'user', content: q });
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

        this.convo.turns.push({ role: 'assistant', content: answer, citations: cites });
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
    await plugin?.saveData({ currentConvoId: this.currentConvoId, convos: this.convos });
  }

  private async persist() {
    this.convo.updatedAt = Date.now();
    this.convos[this.convo.id] = this.convo;
    await this.saveState();
  }
}
