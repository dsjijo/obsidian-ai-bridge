import { App, PluginSettingTab, Setting } from 'obsidian';

export interface BridgeSettings {
  providerId: 'gemini' | 'openai';
  geminiApiKey: string;
  geminiBaseUrl?: string;
  openaiApiKey: string;
  openaiBaseUrl?: string;
  model: string;
  systemPrompt: string;
  customPromptTemplate: string;
  requiredMetadataKeys: string[];
  projectsRoot: string;

  embeddingsModel?: string;          // default 'text-embedding-004'
  ragIndexPath?: string;             // default '.obsidian/plugins/obsidian-ai-bridge/index.json'
  ragChunkSize?: number;             // default 1000
  ragChunkOverlap?: number;          // default 150
  ragInclude?: string[];             // default ['**/*.md']
  ragExclude?: string[];             // default ['.obsidian/**', '**/.trash/**']
  ragTopK?: number;                  // default 8
  ragMaxContextChars?: number;       // default 12000 (budget for retrieved text)
  ragHistoryLimit?: number;          // default 25 messages / conversation
  ragIncludeRoots: string[];   // folders to scan; empty = whole vault
  ragMinChars: number;         // chunker lower bound
  ragMaxChars: number;         // chunker upper bound
  ragTargetChars: number;      // preferred chunk size
}

export const DEFAULT_SETTINGS: BridgeSettings = {
  providerId: 'gemini',
  geminiApiKey: '',
  geminiBaseUrl: '',
  openaiApiKey: '',
  openaiBaseUrl: '',
  model: 'gemini-2.5-pro',            // modern default
  systemPrompt: `You are an Obsidian note formatter.

Return STRICT JSON ONLY (no prose, no code fences).
Schema:
{
  "content": "<markdown body>",
  "metadata": {
    "title": "<string or empty>",
    "project": "<Project Name or empty>",
    "tags": ["tag-1", "tag-2"],
    "links": ["[[WikiLink]]", "https://url"]
  }
}

Rules:
- Do not invent facts. If unsure, leave the field empty.
- If the project is clear, set metadata.project to that exact name; otherwise set it to "" (empty). Never use a person’s name as the project.
- Prefer the project/entity over people in metadata.links; include the project once.
- "content" must be clean Markdown (no YAML frontmatter, no JSON, no fences).
- Preserve meaning, entities, dates, and action items.
- If the input is a selection, treat it as a standalone note fragment.
- Never wrap anything in backticks or code fences.
`,
  customPromptTemplate: `Rewrite and structure the note as concise, readable meeting notes. Keep all facts. Use clear Markdown sections:

- Summary
- Key Discussion Points & Decisions
- Attendees (as [[Wiki Links]] if names are present)
- Action Items (bulleted, with owners if mentioned)
- (Optional) Technical Details

Include a single [[Project Name]] link in the body only if the project is known (do not spam it).
Do NOT output YAML frontmatter or code fences. The Markdown body goes to "content" and metadata goes to "metadata" per the System Prompt.

CONTENT:
{{content}}
`,
  requiredMetadataKeys: ['title', 'project', 'tags', 'links'],
  projectsRoot: 'projects' ,

  embeddingsModel: 'text-embedding-004',
  ragIndexPath: '.obsidian/plugins/obsidian-ai-bridge/index.json',
  ragChunkSize: 1000,
  ragChunkOverlap: 150,
  ragInclude: ['**/*.md'],
  ragExclude: ['.obsidian/**', '**/.trash/**'],
  ragTopK: 8,
  ragMaxContextChars: 12000,
  ragHistoryLimit: 25,
  ragIncludeRoots: ['projects'],     // set [] if you want whole vault
  ragMinChars: 200,
  ragMaxChars: 1200,
  ragTargetChars: 800,
};


export class BridgeSettingTab extends PluginSettingTab {
  plugin: any;
  constructor(app: App, plugin: any) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.createEl('h2', { text: 'AI Bridge Settings' });

    new Setting(containerEl)
    .setName('Projects root')
    .setDesc('Top-level folder for projects')
    .addText(t => t.setPlaceholder('projects')
        .setValue(this.plugin.settings.projectsRoot || 'projects')
        .onChange(async (v) => { this.plugin.settings.projectsRoot = v || 'projects'; await this.plugin.saveSettings(); }));


    new Setting(containerEl)
      .setName('Provider')
      .setDesc('Choose the AI provider to use')
      .addDropdown(d => d
        .addOption('gemini', 'Google Gemini')
        .addOption('openai', 'OpenAI')
        .setValue(this.plugin.settings.providerId)
        .onChange(async (v) => {
          this.plugin.settings.providerId = v as any;
          await this.plugin.saveSettings();
          this.display();
        }));

    if (this.plugin.settings.providerId === 'gemini') {
      new Setting(containerEl)
        .setName('Gemini API Key')
        .addText(t => t.setPlaceholder('AIza...')
          .setValue(this.plugin.settings.geminiApiKey || '')
          .onChange(async (v) => { this.plugin.settings.geminiApiKey = v; await this.plugin.saveSettings(); }));
      new Setting(containerEl)
        .setName('Gemini Base URL (optional)')
        .setDesc('Default: https://generativelanguage.googleapis.com')
        .addText(t => t.setPlaceholder('https://...')
          .setValue(this.plugin.settings.geminiBaseUrl || '')
          .onChange(async (v) => { this.plugin.settings.geminiBaseUrl = v; await this.plugin.saveSettings(); }));
      new Setting(containerEl)
        .setName('Model')
        .setDesc('e.g., gemini-1.5-flash, gemini-1.5-pro')
        .addText(t => t.setValue(this.plugin.settings.model)
          .onChange(async (v) => { this.plugin.settings.model = v; await this.plugin.saveSettings(); }));
    } else {
      new Setting(containerEl)
        .setName('OpenAI API Key')
        .addText(t => t.setPlaceholder('sk-...')
          .setValue(this.plugin.settings.openaiApiKey || '')
          .onChange(async (v) => { this.plugin.settings.openaiApiKey = v; await this.plugin.saveSettings(); }));
      new Setting(containerEl)
        .setName('OpenAI Base URL (optional)')
        .setDesc('Default: https://api.openai.com (override for Azure/OpenAI-compatible endpoints)')
        .addText(t => t.setPlaceholder('https://...')
          .setValue(this.plugin.settings.openaiBaseUrl || '')
          .onChange(async (v) => { this.plugin.settings.openaiBaseUrl = v; await this.plugin.saveSettings(); }));
      new Setting(containerEl)
        .setName('Model')
        .setDesc('e.g., gpt-4o-mini')
        .addText(t => t.setValue(this.plugin.settings.model)
          .onChange(async (v) => { this.plugin.settings.model = v; await this.plugin.saveSettings(); }));
    }

    new Setting(containerEl)
      .setName('System Prompt')
      .setDesc('Used to backfill mandatory metadata if custom prompt omits them. Kept provider-agnostic.')
      .addTextArea(t => t.setValue(this.plugin.settings.systemPrompt)
        .onChange(async (v) => { this.plugin.settings.systemPrompt = v; await this.plugin.saveSettings(); }));

    new Setting(containerEl)
      .setName('Custom Prompt Template')
      .setDesc('Must include {{content}} placeholder. This text is what the model sees as the task.')
      .addTextArea(t => t.setValue(this.plugin.settings.customPromptTemplate)
        .onChange(async (v) => { this.plugin.settings.customPromptTemplate = v; await this.plugin.saveSettings(); }));

    new Setting(containerEl)
      .setName('Required Metadata Keys')
      .setDesc('Comma-separated keys to enforce when missing (default: tags, links)')
      .addText(t => t.setValue(this.plugin.settings.requiredMetadataKeys.join(', '))
        .onChange(async (v) => {
          this.plugin.settings.requiredMetadataKeys = v.split(',').map(s => s.trim()).filter(Boolean);
          await this.plugin.saveSettings();
        }));
  }
}