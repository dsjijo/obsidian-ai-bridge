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
        display: flex;
        flex-direction: column;
        height: 100%;
        gap: 0.75rem;
        padding: 1rem;
        box-sizing: border-box;
      }
      .ai-rag-header {
        display: flex;
        align-items: center;
        gap: 0.75rem;
      }
      .ai-rag-status {
        font-size: 0.8rem;
        color: var(--text-muted);
        margin-left: auto;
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
    // Build UI
    this.container = this.contentEl.createDiv({ cls: 'ai-rag-chat' });

    const header = this.container.createDiv({ cls: 'ai-rag-header' });
    header.createEl('h3', { text: 'Ask your Vault' });

    const status = header.createEl('span', { cls: 'ai-rag-status', text: '' });

    const reindexBtn = header.createEl('button', { text: 'Reindex' });
    reindexBtn.onclick = async () => {
      const n = new Notice('Reindexing vault…', 0);
      try {
        await this.indexer.rebuild();
        await this.retriever.reload(); // 👈 ensure in-memory copy is refreshed
        const s = this.retriever.getStats();
        status.setText(`Indexed ${s.totalChunks} chunks • updated ${new Date(s.updatedAt).toLocaleTimeString()}`);
        new Notice(`Index rebuilt (${s.totalChunks} chunks).`);
      } catch (e: any) {
        new Notice(e.message || String(e));
      } finally {
        n.hide();
      }
    };

    // Conversation history
    this.convo = await this.loadOrCreateConvo();
    const history = this.container.createDiv({ cls: 'ai-rag-history' });

    // Input area
    const inputWrap = this.container.createDiv({ cls: 'ai-rag-input' });
    const ta = inputWrap.createEl('textarea', { attr: { rows: 3, placeholder: 'Ask a question… (Ctrl/Cmd+Enter to send)' } });
    const send = inputWrap.createEl('button'); setIcon(send, 'send');

    // Initial retriever load + status
    await this.retriever.reload(); // 👈 load whatever is on disk right now
    const stats0 = this.retriever.getStats();
    if (stats0.totalChunks === 0) {
      new Notice('RAG index empty. Click Reindex first.');
      status.setText('Index empty');
    } else {
      status.setText(`Indexed ${stats0.totalChunks} chunks • updated ${new Date(stats0.updatedAt).toLocaleTimeString()}`);
    }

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
      history.scrollTo(0, history.scrollHeight);
    };

    const ask = async (q: string) => {
      if (!q.trim()) return;
      ta.setAttr('disabled', 'true'); send.setAttr('disabled', 'true');

      this.convo.turns.push({ role: 'user', content: q });
      await this.persist(); await renderTurns();

      try {
        // Make sure latest changes are in index and loaded
        await this.indexer.incremental();
        await this.retriever.reload(); // 👈 important

        // Embed the question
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

        // Retrieve top-k chunks
        const topk = await this.retriever.topK(qv, this.settings.ragTopK!);
        if (!topk.length) throw new Error('No relevant chunks found. Try Reindex.');

        // Build context (respect token/char budget)
        let ctx = '';
        const links: string[] = [];
        for (const c of topk) {
          const tag = `[[${c.path}${c.heading ? `#${c.heading}` : ''}]]`;
          const chunk = `${tag}\n${c.text.trim()}`;
          if (ctx.length + chunk.length > (this.settings.ragMaxContextChars!)) break;
          ctx += (ctx ? '\n\n---\n\n' : '') + chunk;
          links.push(tag);
        }

        // Add short history (last N turns)
        const recent = this.convo.turns.slice(-Math.max(2, Math.min(this.settings.ragHistoryLimit!, this.convo.turns.length)));
        const historyText = recent.map(t => `${t.role.toUpperCase()}: ${t.content}`).join('\n\n');

        // Call Gemini with JSON contract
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
        const text = (data?.candidates?.[0]?.content?.parts || []).map((p: any) => p?.text || '').join('\n');

        // Robust JSON parse
        let parsed: { content?: string; metadata?: { links?: string[] } } = {};
        try { parsed = JSON.parse(text); }
        catch {
          const m = text.match(/\{[\s\S]*\}/); if (m) parsed = JSON.parse(m[0]);
        }
        const answer = parsed?.content || 'Sorry, I could not parse the model output.';
        const cites = (parsed?.metadata?.links || links).filter(Boolean);

        this.convo.turns.push({ role: 'assistant', content: answer, citations: cites });
        await this.persist();
        await renderTurns();
      } catch (e: any) {
        new Notice(e.message || String(e));
      } finally {
        ta.removeAttribute('disabled'); send.removeAttribute('disabled'); ta.value = ''; ta.focus();
      }
    };

    send.onclick = () => ask(ta.value);
    ta.onkeydown = (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) ask(ta.value); };

    await renderTurns();
  }

  async onClose() { this.contentEl.empty(); }

  // ----------------- persistence -----------------
  private async loadOrCreateConvo(): Promise<Conversation> {
    const plugin: any = (this.app as any).plugins.getPlugin('obsidian-ai-bridge');
    const all = (await plugin?.loadData()) || {};
    const curr = all.currentConvoId && all.convos?.[all.currentConvoId];
    if (curr) return curr;
    const id = String(Date.now());
    const convo: Conversation = { id, title: 'New chat', turns: [], createdAt: Date.now(), updatedAt: Date.now() };
    await this.saveAll({ currentConvoId: id, convos: { [id]: convo } });
    return convo;
  }

  private async persist() {
    const plugin: any = (this.app as any).plugins.getPlugin('obsidian-ai-bridge');
    this.convo.updatedAt = Date.now();
    const all = (await plugin?.loadData()) || {};
    all.currentConvoId = this.convo.id;
    all.convos = all.convos || {};
    all.convos[this.convo.id] = this.convo;
    await plugin?.saveData(all);
  }

  private async saveAll(obj: any) {
    const plugin: any = (this.app as any).plugins.getPlugin('obsidian-ai-bridge');
    await plugin?.saveData(obj);
  }
}
