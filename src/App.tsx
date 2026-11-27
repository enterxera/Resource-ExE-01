import { useState } from 'react';
import { Check, Copy, Download, ExternalLink, FileCode2, FolderGit2, Globe, Search } from 'lucide-react';
import { REPO_FILES, type RepoFileItem } from './data/repoFiles';
import { buildZipBlob } from './utils/zipBuilder';

interface LiveTestResult {
  mal_id: number;
  anilist_id: number | null;
  title: string;
  official_sites: string[];
  social_links: Record<string, string[]>;
  streaming_links: Array<{ site: string; url: string }>;
  trailer: { id: string; site: string; url: string; thumbnail: string } | null;
  sources: string[];
  checked_at: string;
}

const PRESET_ANIME = [
  { malId: 1, label: 'Cowboy Bebop' },
  { malId: 52991, label: 'Frieren' },
  { malId: 16498, label: 'Attack on Titan' },
  { malId: 21, label: 'One Piece' },
  { malId: 5114, label: 'FMA: Brotherhood' },
];

const ANILIST_SINGLE_QUERY = `
query ($malId: Int) {
  Media(type: ANIME, idMal: $malId) {
    id
    idMal
    title {
      english
      romaji
    }
    externalLinks {
      url
      site
      type
    }
    trailer {
      id
      site
      thumbnail
    }
  }
}
`;

export default function App() {
  const [selectedFile, setSelectedFile] = useState<RepoFileItem>(REPO_FILES[0]);
  const [copiedPath, setCopiedPath] = useState<string | null>(null);
  const [malInput, setMalInput] = useState<string>('52991');
  const [testLoading, setTestLoading] = useState<boolean>(false);
  const [testError, setTestError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<LiveTestResult | null>(null);

  const handleCopyFile = async (file: RepoFileItem) => {
    try {
      await navigator.clipboard.writeText(file.content);
      setCopiedPath(file.path);
      window.setTimeout(() => {
        setCopiedPath((prev) => (prev === file.path ? null : prev));
      }, 1800);
    } catch {
      setCopiedPath(null);
    }
  };

  const handleDownloadZip = () => {
    const blob = buildZipBlob(
      REPO_FILES.map((file) => ({
        path: file.path,
        content: file.content,
      }))
    );
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'anime-official-links-repo.zip';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  };

  const runLiveTest = async (rawId: string) => {
    const parsed = Number.parseInt(rawId.trim(), 10);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      setTestError('Enter a valid positive MyAnimeList ID (e.g. 52991).');
      return;
    }

    setMalInput(String(parsed));
    setTestLoading(true);
    setTestError(null);

    try {
      const sparql = `
        SELECT ?website ?twitter ?youtube WHERE {
          ?item wdt:P4086 "${parsed}".
          OPTIONAL { ?item wdt:P856 ?website. }
          OPTIONAL { ?item wdt:P2002 ?twitter. }
          OPTIONAL { ?item wdt:P2397 ?youtube. }
        }
      `;

      const [alRes, wdRes] = await Promise.allSettled([
        fetch('https://graphql.anilist.co', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ query: ANILIST_SINGLE_QUERY, variables: { malId: parsed } }),
        }).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`AniList HTTP ${r.status}`)))),
        fetch(`https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(sparql)}`, {
          headers: { Accept: 'application/sparql-results+json' },
        }).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`Wikidata HTTP ${r.status}`)))),
      ]);

      const officialSites: string[] = [];
      const socialLinks: Record<string, string[]> = {};
      const streamingLinks: Array<{ site: string; url: string }> = [];
      const sources: string[] = [];

      const addUnique = (arr: string[], val: string) => {
        if (val && !arr.includes(val)) arr.push(val);
      };

      const addSocial = (key: string, val: string) => {
        if (!val) return;
        if (!socialLinks[key]) socialLinks[key] = [];
        addUnique(socialLinks[key], val);
      };

      let anilistId: number | null = null;
      let title = `MAL #${parsed}`;
      let trailer: LiveTestResult['trailer'] = null;

      if (alRes.status === 'fulfilled' && alRes.value?.data?.Media) {
        const media = alRes.value.data.Media;
        anilistId = media.id ?? null;
        title = media.title?.english || media.title?.romaji || title;
        sources.push('anilist');

        if (media.trailer?.id) {
          const tid = String(media.trailer.id).trim();
          const tsite = String(media.trailer.site || 'youtube').trim().toLowerCase();
          const tthumb = String(media.trailer.thumbnail || '').trim();
          if (tid) {
            trailer = {
              id: tid,
              site: tsite,
              url:
                tsite === 'youtube'
                  ? `https://www.youtube.com/watch?v=${tid}`
                  : tsite === 'dailymotion'
                  ? `https://www.dailymotion.com/video/${tid}`
                  : '',
              thumbnail: tthumb,
            };
          }
        }

        for (const link of media.externalLinks || []) {
          const url = (link.url || '').trim();
          const site = (link.site || '').trim();
          const ltype = (link.type || '').toUpperCase();
          if (!url) continue;

          const siteLower = site.toLowerCase();
          if (siteLower === 'official site') {
            addUnique(officialSites, url);
          } else if (ltype === 'STREAMING') {
            if (!streamingLinks.some((s) => s.url === url)) {
              streamingLinks.push({ site, url });
            }
          } else if (ltype === 'SOCIAL') {
            const key = siteLower === 'x' ? 'twitter' : siteLower.replace(/\s+/g, '_');
            addSocial(key, url);
          } else if (ltype === 'INFO') {
            addSocial('info_links', url);
          }
        }
      }

      if (wdRes.status === 'fulfilled') {
        const bindings = wdRes.value?.results?.bindings || [];
        if (bindings.length > 0) {
          sources.push('wikidata');
        }
        for (const row of bindings) {
          const website = row.website?.value?.trim();
          const twitter = row.twitter?.value?.trim()?.replace(/^@/, '');
          const youtube = row.youtube?.value?.trim();

          if (website) addUnique(officialSites, website);
          if (twitter) addSocial('twitter', `https://x.com/${twitter}`);
          if (youtube) {
            addSocial(
              'youtube',
              youtube.startsWith('http') ? youtube : `https://www.youtube.com/channel/${youtube}`
            );
          }
        }
      }

      if (sources.length === 0) {
        setTestResult(null);
        setTestError(`No matching entry returned from AniList or Wikidata for MAL ID ${parsed}.`);
      } else {
        setTestResult({
          mal_id: parsed,
          anilist_id: anilistId,
          title,
          official_sites: officialSites,
          social_links: socialLinks,
          streaming_links: streamingLinks,
          trailer,
          sources,
          checked_at: new Date().toISOString(),
        });
      }
    } catch (err) {
      setTestError(err instanceof Error ? err.message : 'Failed to fetch live metadata.');
    } finally {
      setTestLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100">
      {/* Three-Zone Top Bar */}
      <header className="border-b border-zinc-800/80 bg-zinc-950/90 backdrop-blur-sm sticky top-0 z-20">
        <div className="max-w-6xl mx-auto px-6 py-4 flex items-center justify-between gap-8">
          <a
            href="#top"
            className="text-lg font-semibold tracking-tight text-zinc-50 whitespace-nowrap shrink-0"
          >
            Clix Links Sync
          </a>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-zinc-400">
            <a href="#files" className="hover:text-zinc-100 transition-colors whitespace-nowrap shrink-0">
              Repository Files
            </a>
            <a href="#tester" className="hover:text-zinc-100 transition-colors whitespace-nowrap shrink-0">
              Live Tester
            </a>
            <a href="#setup" className="hover:text-zinc-100 transition-colors whitespace-nowrap shrink-0">
              Setup Guide
            </a>
          </nav>

          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={handleDownloadZip}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-emerald-500 text-zinc-950 rounded-lg hover:bg-emerald-400 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              Download Repo ZIP
            </button>
          </div>
        </div>
      </header>

      <main id="top" className="max-w-6xl mx-auto px-6 py-12 space-y-16">
        {/* Hero & Verified Pipeline Metrics */}
        <section className="space-y-8">
          <div className="max-w-3xl space-y-4">
            <p className="text-xs font-medium text-emerald-400 tracking-wide">
              GitHub Actions Automation · clix-owner/Resources-Clix
            </p>
            <h1 className="text-3xl sm:text-4xl font-semibold tracking-tight text-zinc-50 [text-wrap:balance]">
              Automated Official Site, Social, Streaming &amp; Trailer Links Repository
            </h1>
            <p className="text-base text-zinc-400 leading-relaxed">
              First run syncs every anime in <span className="font-mono text-zinc-200">anime_merged.json</span> using
              Wikidata SPARQL and batched AniList GraphQL queries. Daily runs refresh Wikidata and fetch only newly
              added or currently airing titles.
            </p>
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-4 border border-zinc-800 rounded-xl divide-y lg:divide-y-0 lg:divide-x divide-zinc-800 bg-zinc-900/40">
            <div className="p-5 space-y-1">
              <div className="text-xs text-zinc-400">Source Entries</div>
              <div className="text-2xl font-semibold font-mono tabular-nums text-zinc-50">32,881</div>
              <div className="text-xs text-zinc-500">From anime_merged.json</div>
            </div>
            <div className="p-5 space-y-1">
              <div className="text-xs text-zinc-400">Wikidata Bulk Pull</div>
              <div className="text-2xl font-semibold font-mono tabular-nums text-zinc-50">7,030</div>
              <div className="text-xs text-zinc-500">Rows fetched in ~2.5s</div>
            </div>
            <div className="p-5 space-y-1">
              <div className="text-xs text-zinc-400">AniList Batching</div>
              <div className="text-2xl font-semibold font-mono tabular-nums text-zinc-50">50 / req</div>
              <div className="text-xs text-zinc-500">Adaptive 30 req/min limit</div>
            </div>
            <div className="p-5 space-y-1">
              <div className="text-xs text-zinc-400">Daily Schedule</div>
              <div className="text-2xl font-semibold font-mono tabular-nums text-zinc-50">02:30 UTC</div>
              <div className="text-xs text-zinc-500">Incremental missing sync</div>
            </div>
          </div>
        </section>

        {/* Repository File Explorer & Viewer */}
        <section id="files" className="space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
            <div className="space-y-1">
              <h2 className="text-xl font-semibold text-zinc-50">01. Repository Files</h2>
              <p className="text-sm text-zinc-400">
                Zero external Python dependencies. Ready to push straight to a new GitHub repository.
              </p>
            </div>
            <div className="text-xs font-mono text-zinc-400 tabular-nums">
              5 workflow &amp; data files · root/
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 border border-zinc-800 rounded-xl overflow-hidden bg-zinc-900/30">
            {/* File Tree Sidebar */}
            <aside className="lg:col-span-4 border-b lg:border-b-0 lg:border-r border-zinc-800 divide-y divide-zinc-800/70">
              {REPO_FILES.map((file) => {
                const active = selectedFile.path === file.path;
                return (
                  <button
                    key={file.path}
                    type="button"
                    onClick={() => setSelectedFile(file)}
                    className={`w-full text-left px-4 py-3.5 transition-colors cursor-pointer flex items-start gap-3 ${
                      active ? 'bg-zinc-800/70 text-zinc-50' : 'hover:bg-zinc-900 text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    <FileCode2 className={`w-4 h-4 mt-0.5 shrink-0 ${active ? 'text-emerald-400' : 'text-zinc-500'}`} />
                    <div className="min-w-0 space-y-1">
                      <div className="text-xs font-mono font-medium truncate">{file.path}</div>
                      <div className="text-xs text-zinc-500 line-clamp-2">{file.summary}</div>
                    </div>
                  </button>
                );
              })}
            </aside>

            {/* Code Preview Pane */}
            <div className="lg:col-span-8 flex flex-col min-w-0">
              <div className="px-4 py-3 border-b border-zinc-800 flex items-center justify-between gap-4 bg-zinc-900/60">
                <div className="flex items-center gap-2 text-xs text-zinc-300 font-mono truncate">
                  <FolderGit2 className="w-4 h-4 text-zinc-500 shrink-0" />
                  <span className="truncate">{selectedFile.path}</span>
                  <span className="text-zinc-600" aria-hidden="true">·</span>
                  <span className="text-zinc-500 font-sans">{selectedFile.language}</span>
                </div>
                <button
                  type="button"
                  onClick={() => handleCopyFile(selectedFile)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-zinc-200 bg-zinc-800 hover:bg-zinc-700 rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  {copiedPath === selectedFile.path ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      Copy File
                    </>
                  )}
                </button>
              </div>

              <div className="overflow-auto max-h-[520px] p-4 bg-zinc-950/80">
                <pre className="text-xs font-mono leading-relaxed text-zinc-300 whitespace-pre">
                  {selectedFile.content || '# Empty placeholder file (.gitkeep)'}
                </pre>
              </div>
            </div>
          </div>
        </section>

        {/* Live Official-Link Tester */}
        <section id="tester" className="space-y-5">
          <div className="space-y-1">
            <h2 className="text-xl font-semibold text-zinc-50">02. Live Merged Link Tester</h2>
            <p className="text-sm text-zinc-400">
              Test the exact AniList + Wikidata merge logic live by MyAnimeList ID before running the GitHub Action.
            </p>
          </div>

          <div className="border border-zinc-800 rounded-xl bg-zinc-900/30 p-6 space-y-6">
            <div className="flex flex-col md:flex-row md:items-center gap-4 justify-between">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  runLiveTest(malInput);
                }}
                className="flex items-center gap-3 w-full md:max-w-md"
              >
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="number"
                    min={1}
                    value={malInput}
                    onChange={(e) => setMalInput(e.target.value)}
                    placeholder="Enter MAL ID (e.g. 52991)"
                    aria-label="MyAnimeList ID"
                    className="w-full pl-9 pr-3 py-2 text-sm font-mono bg-zinc-950 border border-zinc-800 rounded-lg text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-emerald-500"
                  />
                </div>
                <button
                  type="submit"
                  disabled={testLoading}
                  className="px-4 py-2 text-sm font-medium bg-zinc-100 text-zinc-950 rounded-lg hover:bg-zinc-200 disabled:opacity-60 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  {testLoading ? 'Fetching...' : 'Fetch Links'}
                </button>
              </form>

              <div className="flex flex-wrap items-center gap-1.5">
                {PRESET_ANIME.map((preset) => (
                  <button
                    key={preset.malId}
                    type="button"
                    onClick={() => runLiveTest(String(preset.malId))}
                    className="px-2.5 py-1.5 text-xs font-medium bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-300 rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  >
                    {preset.malId} · {preset.label}
                  </button>
                ))}
              </div>
            </div>

            {testError && (
              <div className="p-4 border border-red-900/60 bg-red-950/30 rounded-lg text-sm text-red-300">
                {testError}
              </div>
            )}

            {testLoading && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 animate-pulse">
                <div className="h-36 bg-zinc-900 rounded-lg border border-zinc-800" />
                <div className="h-36 bg-zinc-900 rounded-lg border border-zinc-800" />
              </div>
            )}

            {!testLoading && !testError && !testResult && (
              <div className="p-8 border border-dashed border-zinc-800 rounded-lg text-center space-y-2">
                <Globe className="w-6 h-6 text-zinc-500 mx-auto" />
                <p className="text-sm text-zinc-300 font-medium">Select a sample anime or enter any MAL ID</p>
                <p className="text-xs text-zinc-500">
                  Queries live endpoints at graphql.anilist.co and query.wikidata.org.
                </p>
              </div>
            )}

            {!testLoading && testResult && (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="space-y-4">
                  <div className="space-y-1">
                    <div className="text-xs text-zinc-400 font-mono tabular-nums">
                      MAL #{testResult.mal_id} · AniList #{testResult.anilist_id ?? 'N/A'} · Sources:{' '}
                      {testResult.sources.join(', ')}
                    </div>
                    <h3 className="text-lg font-semibold text-zinc-50">{testResult.title}</h3>
                  </div>

                  <div className="space-y-3 border-t border-zinc-800 pt-4">
                    <div>
                      <div className="text-xs font-medium text-zinc-400 mb-1.5">Official Sites</div>
                      {testResult.official_sites.length > 0 ? (
                        <ul className="space-y-1.5">
                          {testResult.official_sites.map((url) => (
                            <li key={url}>
                              <a
                                href={url}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1.5 text-sm font-mono text-emerald-400 hover:underline break-all"
                              >
                                <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                                {url}
                              </a>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="text-xs text-zinc-500">None listed</p>
                      )}
                    </div>

                    <div>
                      <div className="text-xs font-medium text-zinc-400 mb-1.5">Social Links</div>
                      {Object.keys(testResult.social_links).length > 0 ? (
                        <ul className="space-y-1.5">
                          {Object.entries(testResult.social_links).map(([platform, urls]) =>
                            urls.map((url) => (
                              <li key={`${platform}-${url}`} className="text-xs font-mono text-zinc-300 break-all">
                                <span className="text-zinc-500">{platform}:</span>{' '}
                                <a
                                  href={url}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="text-zinc-200 hover:text-emerald-400 hover:underline"
                                >
                                  {url}
                                </a>
                              </li>
                            ))
                          )}
                        </ul>
                      ) : (
                        <p className="text-xs text-zinc-500">None listed</p>
                      )}
                    </div>

                    <div>
                      <div className="text-xs font-medium text-zinc-400 mb-1.5">
                        Streaming Links ({testResult.streaming_links.length})
                      </div>
                      {testResult.streaming_links.length > 0 ? (
                        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
                          {testResult.streaming_links.map((item) => (
                            <a
                              key={item.url}
                              href={item.url}
                              target="_blank"
                              rel="noreferrer"
                              className="text-zinc-300 hover:text-emerald-400 hover:underline"
                            >
                              {item.site}
                            </a>
                          ))}
                        </div>
                      ) : (
                        <p className="text-xs text-zinc-500">None listed</p>
                      )}
                    </div>

                    <div>
                      <div className="text-xs font-medium text-zinc-400 mb-1.5">Trailer</div>
                      {testResult.trailer?.url ? (
                        <a
                          href={testResult.trailer.url}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1.5 text-sm font-mono text-emerald-400 hover:underline break-all"
                        >
                          <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                          {testResult.trailer.url}
                        </a>
                      ) : (
                        <p className="text-xs text-zinc-500">None listed</p>
                      )}
                    </div>
                  </div>
                </div>

                <div className="border border-zinc-800 rounded-lg bg-zinc-950 p-4 overflow-auto max-h-80">
                  <pre className="text-xs font-mono text-zinc-300 leading-relaxed">
                    {JSON.stringify(testResult, null, 2)}
                  </pre>
                </div>
              </div>
            )}
          </div>
        </section>

        {/* GitHub Setup Guide */}
        <section id="setup" className="space-y-5">
          <div className="space-y-1">
            <h2 className="text-xl font-semibold text-zinc-50">03. GitHub Repository Setup</h2>
            <p className="text-sm text-zinc-400">
              Follow these four steps to launch your initial full sync and enable automated daily updates.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="p-5 border border-zinc-800 rounded-xl bg-zinc-900/30 space-y-2">
              <div className="text-sm font-semibold text-zinc-100">1. Create &amp; Push the Repository</div>
              <p className="text-sm text-zinc-400 leading-relaxed">
                Click <span className="text-zinc-200 font-medium">Download Repo ZIP</span> above, extract it, and push
                the files to a new GitHub repository (e.g.{' '}
                <span className="font-mono text-zinc-300">clix-owner/anime-official-links</span>).
              </p>
            </div>

            <div className="p-5 border border-zinc-800 rounded-xl bg-zinc-900/30 space-y-2">
              <div className="text-sm font-semibold text-zinc-100">2. Enable Workflow Write Permissions</div>
              <p className="text-sm text-zinc-400 leading-relaxed">
                In GitHub open <span className="text-zinc-200">Settings · Actions · General</span>, scroll to Workflow
                permissions, and select <span className="text-zinc-200">Read and write permissions</span> so the bot
                can commit updated JSON files.
              </p>
            </div>

            <div className="p-5 border border-zinc-800 rounded-xl bg-zinc-900/30 space-y-2">
              <div className="text-sm font-semibold text-zinc-100">3. Trigger the First Full Run</div>
              <p className="text-sm text-zinc-400 leading-relaxed">
                Open the <span className="text-zinc-200">Actions</span> tab, select{' '}
                <span className="text-zinc-200">Sync Anime Official Links</span>, and click{' '}
                <span className="text-zinc-200">Run workflow</span>. It processes all 32,881 entries (~22 minutes) with
                checkpoint saves every 25 batches.
              </p>
            </div>

            <div className="p-5 border border-zinc-800 rounded-xl bg-zinc-900/30 space-y-2">
              <div className="text-sm font-semibold text-zinc-100">4. Daily Automated Incremental Sync</div>
              <p className="text-sm text-zinc-400 leading-relaxed">
                Every day at <span className="font-mono text-zinc-300">02:30 UTC</span>, GitHub Actions refreshes
                Wikidata and only queries AniList for newly added anime, currently airing/upcoming shows, and up to 250
                stale entries.
              </p>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
