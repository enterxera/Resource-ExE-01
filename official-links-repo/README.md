# Anime Official Links Dataset

Automated daily dataset providing **Official Websites**, **Social Media Links** (X/Twitter, YouTube, TikTok, Instagram, Facebook), **Streaming Links**, and **YouTube/Dailymotion Trailers** mapped by `mal_id` and `anilist_id` for every anime in [`clix-owner/Resources-Clix`](https://github.com/clix-owner/Resources-Clix).

## How It Works

1. **First Run (Full Sync):**
   - Queries **Wikidata SPARQL** (`P856` official website, `P2002` Twitter/X, `P2397` YouTube) across all MAL & AniList IDs in a single bulk request.
   - Queries **AniList GraphQL v2** in batches of 50 (`id_in` / `idMal_in`) with adaptive rate-limit handling (`30 req/min`) and checkpoints every 25 batches (~22 minutes total for 31,000+ anime).
2. **Daily Auto-Updates (`02:30 UTC`):**
   - Re-queries Wikidata in ~3 seconds.
   - Only queries AniList for **new anime** added to `Resources-Clix`, **currently airing / upcoming** anime, and up to 250 older missing-link entries per day (< 1 minute per daily run).

## Output Files

- `data/official_links.json` — Full JSON map keyed by `mal_id`
- `data/official_links.json.gz` — Gzip-compressed version (~80% smaller for fast backend imports)
- `data/stats.json` — Coverage counts and last sync timestamp

## Record Schema

```json
{
  "52991": {
    "mal_id": 52991,
    "anilist_id": 154587,
    "title": "Frieren: Beyond Journey's End",
    "status": "finished_airing",
    "official_sites": ["https://frieren-anime.jp/"],
    "social_links": {
      "twitter": ["https://twitter.com/anime_frieren"],
      "tiktok": ["https://www.tiktok.com/@anime_frieren"]
    },
    "streaming_links": [
      { "site": "Crunchyroll", "url": "https://www.crunchyroll.com/..." }
    ],
    "trailer": {
      "id": "tR8YH0G67Rk",
      "site": "youtube",
      "url": "https://www.youtube.com/watch?v=tR8YH0G67Rk",
      "thumbnail": "https://i.ytimg.com/vi/tR8YH0G67Rk/hqdefault.jpg"
    },
    "sources": ["anilist", "wikidata"],
    "last_checked_at": "2026-11-27T05:00:00Z"
  }
}
```

## Setup on GitHub

1. Create a new GitHub repository (e.g. `clix-owner/anime-official-links`).
2. Push all files from this folder to `main`.
3. Go to **Settings -> Actions -> General -> Workflow permissions** and select **Read and write permissions**.
4. Open the **Actions** tab, select **Sync Anime Official Links**, and click **Run workflow** to trigger the initial full sync.
