import { App, Editor, MarkdownView, Notice, Plugin, TFile } from 'obsidian';
import { BridgeSettings, DEFAULT_SETTINGS, BridgeSettingTab } from './settings';
import { PROVIDERS } from './providers';
import { fillTemplate, splitFrontmatter, joinFrontmatter, enforceMetadata } from './utils';
import { VIEW_TYPE_RAG_CHAT, RagChatView } from './rag-chat-view';
import { reindexVault } from './rag-core';
import type { WorkspaceLeaf } from 'obsidian';

export default class AIBridgePlugin extends Plugin {

    settings!: BridgeSettings;
    statusBarItemEl: HTMLElement | null = null;

    private root() { return this.settings.projectsRoot || 'projects'; }

    private async projectFolderExists(name: string): Promise<boolean> {
        const p = `${this.root()}/${name}`;
        return await this.app.vault.adapter.exists(p);
    }

    private extractFirstWikiLink(text: string): string | null {
        const m = text.match(/\[\[([^\]]+)\]\]/);
        return m ? m[1].trim() : null;
    }

    /**
     * Project resolution priority:
     * 1) frontmatter.project
     * 2) metadata.project
     * 3) metadata.links that already exist as projects/<name>
     * 4) first [[...]] in content that exists as a project folder
     * 5) Misc
     */
    private async resolveProjectName(
        res: { content: string; metadata?: any },
        currentFullText: string
    ): Promise<string> {
        const { fm } = splitFrontmatter(currentFullText);
        if (fm?.project && typeof fm.project === 'string' && fm.project.trim()) return fm.project.trim();

        const metaProject = res.metadata?.project;
        if (metaProject && typeof metaProject === 'string' && metaProject.trim()) return metaProject.trim();

        const linkNames = (res.metadata?.links || [])
            .map((s: string) => (s.match(/\[\[([^\]]+)\]\]/)?.[1] ?? '').trim())
            .filter(Boolean);

        for (const name of linkNames) {
            if (await this.projectFolderExists(name)) return name;
        }

        const bodyLink = this.extractFirstWikiLink(res.content);
        if (bodyLink && await this.projectFolderExists(bodyLink)) return bodyLink;

        return 'Misc';
    }

    private escapeRegex(s: string) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

private asProjectIndexLink(name: string) {
  return `[[${this.root()}/${name}/index|${name}]]`;
}

/** If a link looks like [[Some Name]] and a project folder exists with that name,
 *  rewrite to [[projects/Some Name/index|Some Name]] */
private async normalizeWikiLinksToProjectIndex(
  text: string
): Promise<string> {
  const re = /\[\[([^\]\|#]+)(?:#[^\|\]]*)?(?:\|[^\]]*)?\]\]/g; // [[target][|alias]][#heading]
  const parts: Array<{start:number; end:number; replacement:string}> = [];
  let m: RegExpExecArray | null;

  while ((m = re.exec(text))) {
    const raw = m[0];
    const target = m[1].trim();
    if (!target) continue;

    if (await this.projectFolderExists(target)) {
      const replacement = this.asProjectIndexLink(target);
      parts.push({ start: m.index, end: m.index + raw.length, replacement });
    }
  }

  if (!parts.length) return text;
  // apply replacements right-to-left
  parts.sort((a,b) => b.start - a.start);
  let out = text;
  for (const p of parts) {
    out = out.slice(0, p.start) + p.replacement + out.slice(p.end);
  }
  return out;
}

/** Normalize a list of link strings for frontmatter */
private async normalizeFrontmatterLinks(
  links: string[] | undefined
): Promise<string[]> {
  if (!Array.isArray(links) || !links.length) return [];
  const out: string[] = [];
  for (const l of links) {
    const nameMatch = l.match(/\[\[([^\]\|#]+)\]/);
    const name = (nameMatch?.[1] ?? l).trim();
    if (await this.projectFolderExists(name)) {
      out.push(this.asProjectIndexLink(name));
    } else {
      out.push(l);
    }
  }
  // de-dupe
  return Array.from(new Set(out));
}

    async onload() {
        await this.loadSettings();

        this.addRibbonIcon('sparkles', 'AI Bridge: Run on Selection', async () => {
            await this.runOnSelection();
        });

        this.addCommand({
            id: 'ai-bridge-selection',
            name: 'Run Custom Prompt on Selection (replace selection)',
            editorCallback: async (editor: Editor) => await this.runOnSelection(editor),
        });

        this.addCommand({
            id: 'ai-bridge-whole-note',
            name: 'Run Custom Prompt on Whole Note (replace whole note)',
            editorCallback: async (editor: Editor) => await this.runOnWholeNote(editor),
        });

        this.addSettingTab(new BridgeSettingTab(this.app, this));

        this.statusBarItemEl = this.addStatusBarItem();
        this.statusBarItemEl.setText('');

        // RAG view registration
// registration
this.registerView(VIEW_TYPE_RAG_CHAT, (leaf) => new RagChatView(leaf, this.settings));

// command to open the view
this.addCommand({
  id: 'ai-bridge-open-rag-chat',
  name: 'RAG: Open Chat',
  callback: async () => {
    // Try to reuse an existing right leaf; otherwise force-create one.
    let leaf = this.app.workspace.getRightLeaf(false) as WorkspaceLeaf | null;
    if (!leaf) {
      leaf = this.app.workspace.getRightLeaf(true) as WorkspaceLeaf | null;
    }
    if (!leaf) {
      new Notice('Could not open RAG chat (no workspace leaf available).');
      return;
    }

    await leaf.setViewState({ type: VIEW_TYPE_RAG_CHAT, active: true });
    this.app.workspace.revealLeaf(leaf);
  }
});

this.addCommand({
  id: 'rag-reindex',
  name: 'RAG: Reindex vault',
  callback: async () => {
    new Notice('RAG: indexing…', 0);
    try {
      await reindexVault(this.app, {
        geminiApiKey: this.settings.geminiApiKey,
        geminiBaseUrl: this.settings.geminiBaseUrl,
        ragIncludeRoots: this.settings.ragIncludeRoots,
        ragMinChars: this.settings.ragMinChars,
        ragTargetChars: this.settings.ragTargetChars,
        ragMaxChars: this.settings.ragMaxChars,
      });
      new Notice('RAG: index complete');
    } catch (e:any) {
      console.error(e);
      new Notice(`RAG failed: ${e.message || e}`);
    }
  }
});
    }

    onunload() {}

    async loadSettings() { this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData()); }
    async saveSettings() { await this.saveData(this.settings); }

    private getProviderAndKey() {
        const provider = PROVIDERS[this.settings.providerId];
        if (!provider) throw new Error('Provider not found');

        const apiKey = this.settings.providerId === 'gemini'
            ? this.settings.geminiApiKey
            : this.settings.openaiApiKey;
        const baseUrl = this.settings.providerId === 'gemini'
            ? this.settings.geminiBaseUrl
            : this.settings.openaiBaseUrl;

        if (!apiKey) throw new Error('API key missing in settings');
        return { provider, apiKey, baseUrl };
    }

    private getActiveEditor(): Editor | null {
        const view = this.app.workspace.getActiveViewOfType(MarkdownView);
        return view?.editor ?? null;
    }

    private getSelectionOrAll(editor: Editor): { selection: boolean; text: string } {
        const sel = editor.getSelection();
        if (sel && sel.length > 0) return { selection: true, text: sel };
        return { selection: false, text: editor.getValue() };
    }

    private slugify(s: string) {
        return s.toLowerCase().replace(/[^a-z0-9\s-]/g, '').trim().replace(/\s+/g, '-').replace(/-+/g, '-');
    }
    private ymd(date: Date) {
        const y = date.getFullYear();
        const m = String(date.getMonth() + 1).padStart(2, '0');
        const d = String(date.getDate()).padStart(2, '0');
        return `${y}-${m}-${d}`;
    }
    private firstH1(markdown: string): string | null {
        const m = markdown.match(/^#\s+(.+)$/m);
        return m ? m[1].trim() : null;
    }

    private async ensureProjectStructure(projectName: string) {
        const root = this.root();
        const projectFolder = `${root}/${projectName}`;
        const meetingsFolder = `${projectFolder}/meetings`;
        const indexPath = `${projectFolder}/index.md`;
        const a = this.app.vault.adapter;

        if (!(await a.exists(projectFolder))) await this.app.vault.createFolder(projectFolder);
        if (!(await a.exists(meetingsFolder))) await this.app.vault.createFolder(meetingsFolder);
        if (!(await a.exists(indexPath))) {
            const tpl = `# ${projectName}\n\n## Meetings\n`;
            await this.app.vault.create(indexPath, tpl);
        }
    }

    private async appendToProjectIndex(projectName: string, fileBase: string, title: string, dateISO: string) {
        const indexPath = `${this.root()}/${projectName}/index.md`;
        const indexFile = this.app.vault.getAbstractFileByPath(indexPath) as TFile;
        if (!indexFile) return;
        const current = await this.app.vault.read(indexFile);
        const line = `\n- ${dateISO} — [[meetings/${fileBase}|${title}]]`;
        if (!current.includes(`[[meetings/${fileBase}`)) {
            await this.app.vault.modify(indexFile, current + line);
        }
    }

    private async moveAndRenameToProject(projectName: string, desiredTitle: string) {
        const file = this.app.workspace.getActiveFile();
        if (!file) return null;
        const date = new Date(file.stat.ctime || Date.now());
        const datePrefix = this.ymd(date);
        const slug = this.slugify(desiredTitle || file.basename);
        const base = `${datePrefix}-${slug}`;
        const target = `${this.root()}/${projectName}/meetings/${base}.md`;
        await this.app.fileManager.renameFile(file, target);
        return { base, target, dateISO: datePrefix };
    }

    private async postProcessAfterAI(res: { content: string; metadata?: any }) {
  const file = this.app.workspace.getActiveFile();
  if (!file) return;

  const currentText = await this.app.vault.read(file);
  const title = res.metadata?.title || this.firstH1(res.content) || file.basename;
  const projectName = await this.resolveProjectName(res, currentText);

  await this.ensureProjectStructure(projectName);
  const moved = await this.moveAndRenameToProject(projectName, title);
  if (moved) await this.appendToProjectIndex(projectName, moved.base, title, moved.dateISO);

  const targetPath = moved?.target || file.path;
  const targetFile = this.app.vault.getAbstractFileByPath(targetPath) as TFile;
  const afterMoveText = await this.app.vault.read(targetFile);
  const { fm } = splitFrontmatter(afterMoveText);

  // 1) Normalize inline wiki-links in the AI body
  const normalizedBody = await this.normalizeWikiLinksToProjectIndex(res.content);

  // 2) Normalize frontmatter links (respect model-provided metadata first)
  const modelLinks = Array.isArray(res.metadata?.links) ? res.metadata!.links as string[] : [];
  const normalizedLinks = await this.normalizeFrontmatterLinks(modelLinks);

  // 3) Build final frontmatter
  const merged = enforceMetadata(
    { ...fm, title, subtitle: 'Meeting Notes', project: projectName, links: normalizedLinks },
    { ...res.metadata, links: normalizedLinks }, // ensure links are the normalized ones
    this.settings.requiredMetadataKeys
  );

  const finalDoc = joinFrontmatter(merged, normalizedBody);
  await this.app.vault.modify(targetFile, finalDoc);
}

    private async runOnSelection(editor?: Editor) {
        const ed = editor || this.getActiveEditor();
        if (!ed) return new Notice('No active editor');

        const { selection, text } = this.getSelectionOrAll(ed);
        const busy = new Notice('✨ AI Bridge: running...', 0);
        this.statusBarItemEl?.setText('⏳ AI Bridge...');

        try {
            const { provider, apiKey, baseUrl } = this.getProviderAndKey();
            const custom = fillTemplate(this.settings.customPromptTemplate, text);

            const res = await provider.generate(apiKey, {
                model: this.settings.model,
                systemPrompt: this.settings.systemPrompt,
                customPrompt: custom,
                content: text
            }, baseUrl);

            if (selection) {
                ed.replaceSelection(res.content);
            } else {
                ed.setValue(res.content);
            }

            await this.postProcessAfterAI(res);
            new Notice('✅ AI Bridge: selection updated and organized');
        } catch (e: any) {
            console.error(e);
            new Notice(`❌ AI Bridge error: ${e.message || e}`);
            this.statusBarItemEl?.setText('❌ Error');
        } finally {
            busy.hide();
            setTimeout(() => this.statusBarItemEl?.setText(''), 1500);
        }
    }

    private async runOnWholeNote(editor?: Editor) {
        const ed = editor || this.getActiveEditor();
        if (!ed) return new Notice('No active editor');

        const busy = new Notice('✨ AI Bridge: running...', 0);
        this.statusBarItemEl?.setText('⏳ AI Bridge...');

        try {
            const full = ed.getValue();
            const { fm, body } = splitFrontmatter(full);

            const { provider, apiKey, baseUrl } = this.getProviderAndKey();
            const custom = fillTemplate(this.settings.customPromptTemplate, body);

            const res = await provider.generate(apiKey, {
                model: this.settings.model,
                systemPrompt: this.settings.systemPrompt,
                customPrompt: custom,
                content: body
            }, baseUrl);

            await this.postProcessAfterAI(res);
            new Notice('✅ AI Bridge: whole note updated and organized');
        } catch (e: any) {
            console.error(e);
            new Notice(`❌ AI Bridge error: ${e.message || e}`);
            this.statusBarItemEl?.setText('❌ Error');
        } finally {
            busy.hide();
            setTimeout(() => this.statusBarItemEl?.setText(''), 1500);
        }
    }
}
