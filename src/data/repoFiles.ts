import readmeContent from '../../official-links-repo/README.md?raw';
import gitignoreContent from '../../official-links-repo/.gitignore?raw';
import workflowContent from '../../official-links-repo/.github/workflows/sync-official-links.yml?raw';
import pythonScriptContent from '../../official-links-repo/scripts/sync_official_links.py?raw';
import gitkeepContent from '../../official-links-repo/data/.gitkeep?raw';

export interface RepoFileItem {
  path: string;
  label: string;
  language: string;
  summary: string;
  content: string;
}

export const REPO_FILES: RepoFileItem[] = [
  {
    path: '.github/workflows/sync-official-links.yml',
    label: 'sync-official-links.yml',
    language: 'YAML',
    summary: 'Daily 02:30 UTC cron schedule and manual full-sync trigger',
    content: workflowContent,
  },
  {
    path: 'scripts/sync_official_links.py',
    label: 'sync_official_links.py',
    language: 'Python',
    summary: 'Wikidata SPARQL + AniList GraphQL batch syncer with checkpointing',
    content: pythonScriptContent,
  },
  {
    path: 'README.md',
    label: 'README.md',
    language: 'Markdown',
    summary: 'Repository setup instructions, schema documentation, and output files',
    content: readmeContent,
  },
  {
    path: '.gitignore',
    label: '.gitignore',
    language: 'Text',
    summary: 'Ignores Python cache and temporary checkpoint artifacts',
    content: gitignoreContent,
  },
  {
    path: 'data/.gitkeep',
    label: 'data/.gitkeep',
    language: 'Text',
    summary: 'Output directory for official_links.json, .json.gz, and stats.json',
    content: gitkeepContent,
  },
];
