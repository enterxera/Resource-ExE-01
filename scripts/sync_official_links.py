#!/usr/bin/env python3
"""
Sync Official Websites, Social Links, and Streaming Links for all anime
in clix-owner/Resources-Clix/anime_merged.json.

Sources:
  1. Wikidata SPARQL (CC0) - fast bulk query (~3 seconds for all items)
  2. AniList GraphQL v2 (batches of 50 via id_in / idMal_in, adaptive rate limit)

Behavior:
  - First run (no existing output): processes ALL entries in anime_merged.json,
    saving checkpoints every 25 batches so progress is never lost.
  - Daily runs: refreshes Wikidata in full, then queries AniList ONLY for:
      * newly added anime not yet in data/official_links.json
      * currently airing or upcoming anime (links often appear around release)
      * optional small batch of stale empty entries (>30 days old)
"""

from __future__ import annotations

import argparse
import gzip
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

SOURCE_URL = os.environ.get(
    "SOURCE_ANIME_JSON_URL",
    "https://raw.githubusercontent.com/clix-owner/Resources-Clix/main/anime_merged.json",
)
ANILIST_ENDPOINT = "https://graphql.anilist.co"
WIKIDATA_ENDPOINT = "https://query.wikidata.org/sparql"
USER_AGENT = "ClixOfficialLinksSync/1.0 (https://github.com/clix-owner)"

ROOT_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT_DIR / "data"
OUTPUT_JSON = DATA_DIR / "official_links.json"
OUTPUT_GZ = DATA_DIR / "official_links.json.gz"
STATS_JSON = DATA_DIR / "stats.json"

ANILIST_QUERY_BY_ID = """
query ($ids: [Int]) {
  Page(page: 1, perPage: 50) {
    media(type: ANIME, id_in: $ids) {
      id
      idMal
      externalLinks {
        url
        site
        type
        language
      }
      trailer {
        id
        site
        thumbnail
      }
    }
  }
}
"""

ANILIST_QUERY_BY_MAL = """
query ($malIds: [Int]) {
  Page(page: 1, perPage: 50) {
    media(type: ANIME, idMal_in: $malIds) {
      id
      idMal
      externalLinks {
        url
        site
        type
        language
      }
      trailer {
        id
        site
        thumbnail
      }
    }
  }
}
"""

WIKIDATA_QUERY = """
SELECT ?mal ?anilist ?website ?twitter ?youtube WHERE {
  { ?item wdt:P4086 ?mal. } UNION { ?item wdt:P8729 ?anilist. }
  OPTIONAL { ?item wdt:P856 ?website. }
  OPTIONAL { ?item wdt:P2002 ?twitter. }
  OPTIONAL { ?item wdt:P2397 ?youtube. }
  FILTER(BOUND(?website) || BOUND(?twitter) || BOUND(?youtube))
}
"""


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_iso(ts: str | None) -> datetime | None:
    if not ts:
        return None
    try:
        return datetime.fromisoformat(ts.replace("Z", "+00:00"))
    except ValueError:
        return None


def fetch_source_anime(url: str) -> list[dict[str, Any]]:
    print(f"[1/4] Downloading source dataset from {url} ...")
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=120) as resp:
        raw = resp.read().decode("utf-8")
    data = json.loads(raw)
    if not isinstance(data, list):
        raise ValueError("Expected anime_merged.json to be a JSON array")
    print(f"      Loaded {len(data):,} anime entries.")
    return data


def load_existing_links() -> dict[str, dict[str, Any]]:
    if OUTPUT_JSON.exists():
        print(f"      Loading existing dataset from {OUTPUT_JSON} ...")
        with OUTPUT_JSON.open("r", encoding="utf-8") as f:
            return json.load(f)
    if OUTPUT_GZ.exists():
        print(f"      Loading existing dataset from {OUTPUT_GZ} ...")
        with gzip.open(OUTPUT_GZ, "rt", encoding="utf-8") as f:
            return json.load(f)
    return {}


def fetch_wikidata_map() -> tuple[dict[int, dict[str, Any]], dict[int, dict[str, Any]]]:
    print("[2/4] Querying Wikidata SPARQL for official websites & social handles ...")
    url = f"{WIKIDATA_ENDPOINT}?format=json&query={urllib.parse.quote(WIKIDATA_QUERY)}"
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": USER_AGENT,
            "Accept": "application/sparql-results+json",
        },
    )
    by_mal: dict[int, dict[str, Any]] = {}
    by_anilist: dict[int, dict[str, Any]] = {}

    try:
        with urllib.request.urlopen(req, timeout=90) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
    except Exception as exc:
        print(f"      Warning: Wikidata SPARQL query failed ({exc}). Continuing with AniList.")
        return by_mal, by_anilist

    rows = payload.get("results", {}).get("bindings", [])
    print(f"      Received {len(rows):,} Wikidata rows.")

    def ensure_bucket(store: dict[int, dict[str, Any]], key: int) -> dict[str, Any]:
        if key not in store:
            store[key] = {"official_sites": [], "twitter": [], "youtube": []}
        return store[key]

    def add_unique(lst: list[str], val: str) -> None:
        if val and val not in lst:
            lst.append(val)

    for row in rows:
        website = row.get("website", {}).get("value", "").strip()
        twitter_handle = row.get("twitter", {}).get("value", "").strip().lstrip("@")
        youtube_id = row.get("youtube", {}).get("value", "").strip()

        twitter_url = f"https://x.com/{twitter_handle}" if twitter_handle else ""
        youtube_url = (
            youtube_id
            if youtube_id.startswith("http")
            else (f"https://www.youtube.com/channel/{youtube_id}" if youtube_id else "")
        )

        mal_raw = row.get("mal", {}).get("value")
        al_raw = row.get("anilist", {}).get("value")

        for store, raw_id in ((by_mal, mal_raw), (by_anilist, al_raw)):
            if not raw_id or not str(raw_id).isdigit():
                continue
            bucket = ensure_bucket(store, int(raw_id))
            if website:
                add_unique(bucket["official_sites"], website)
            if twitter_url:
                add_unique(bucket["twitter"], twitter_url)
            if youtube_url:
                add_unique(bucket["youtube"], youtube_url)

    return by_mal, by_anilist


def anilist_post(query: str, variables: dict[str, Any]) -> list[dict[str, Any]]:
    body = json.dumps({"query": query, "variables": variables}).encode("utf-8")
    max_attempts = 6

    for attempt in range(1, max_attempts + 1):
        req = urllib.request.Request(
            ANILIST_ENDPOINT,
            data=body,
            headers={
                "Content-Type": "application/json",
                "Accept": "application/json",
                "User-Agent": USER_AGENT,
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                remaining_hdr = resp.headers.get("X-RateLimit-Remaining")
                reset_hdr = resp.headers.get("X-RateLimit-Reset")
                data = json.loads(resp.read().decode("utf-8"))

                # Adaptive throttle to respect AniList's 30 req/min limit cleanly
                if remaining_hdr is not None and remaining_hdr.isdigit():
                    rem = int(remaining_hdr)
                    if rem <= 2:
                        sleep_for = 62.0
                        if reset_hdr and reset_hdr.isdigit():
                            delta = int(reset_hdr) - int(time.time()) + 2
                            if 1 <= delta <= 90:
                                sleep_for = float(delta)
                        print(f"      Rate limit low (remaining={rem}), sleeping {sleep_for:.1f}s ...")
                        time.sleep(sleep_for)
                    else:
                        time.sleep(2.1)
                else:
                    time.sleep(2.1)

                if "errors" in data and not data.get("data"):
                    raise RuntimeError(f"GraphQL errors: {data['errors']}")

                return data.get("data", {}).get("Page", {}).get("media", []) or []

        except urllib.error.HTTPError as err:
            if err.code == 429:
                retry_after = err.headers.get("Retry-After")
                wait_s = float(retry_after) + 2.0 if (retry_after and retry_after.isdigit()) else 62.0
                print(f"      HTTP 429 rate limited (attempt {attempt}/{max_attempts}), waiting {wait_s:.1f}s ...")
                time.sleep(wait_s)
            elif err.code >= 500:
                wait_s = min(30.0, 2.0 ** attempt)
                print(f"      HTTP {err.code} from AniList (attempt {attempt}/{max_attempts}), retrying in {wait_s:.1f}s ...")
                time.sleep(wait_s)
            else:
                print(f"      HTTP {err.code} on AniList batch: {err.reason}")
                return []
        except Exception as exc:
            wait_s = min(30.0, 2.0 ** attempt)
            print(f"      Network error ({exc}), retrying in {wait_s:.1f}s ...")
            time.sleep(wait_s)

    print("      Warning: Exhausted retries for batch, continuing.")
    return []


def normalize_anilist_links(media: dict[str, Any]) -> dict[str, Any]:
    official_sites: list[str] = []
    social_links: dict[str, list[str]] = {}
    streaming_links: list[dict[str, str]] = []

    social_site_map = {
        "twitter": "twitter",
        "x": "twitter",
        "youtube": "youtube",
        "facebook": "facebook",
        "instagram": "instagram",
        "tiktok": "tiktok",
        "bilibili": "bilibili",
        "weibo": "weibo",
    }

    for link in media.get("externalLinks") or []:
        url = (link.get("url") or "").strip()
        site = (link.get("site") or "").strip()
        ltype = (link.get("type") or "").upper()
        if not url:
            continue

        site_lower = site.lower()
        if site_lower == "official site":
            if url not in official_sites:
                official_sites.append(url)
        elif ltype == "SOCIAL" or site_lower in social_site_map:
            key = social_site_map.get(site_lower, site_lower.replace(" ", "_"))
            bucket = social_links.setdefault(key, [])
            if url not in bucket:
                bucket.append(url)
        elif ltype == "STREAMING":
            entry = {"site": site, "url": url}
            if entry not in streaming_links:
                streaming_links.append(entry)
        elif ltype == "INFO":
            # Keep other official/info links (e.g. Official Site variants) separated cleanly
            key = "info_links"
            bucket = social_links.setdefault(key, [])
            if url not in bucket:
                bucket.append(url)

    raw_trailer = media.get("trailer") or None
    trailer: dict[str, str] | None = None
    if isinstance(raw_trailer, dict) and raw_trailer.get("id"):
        tid = str(raw_trailer["id"]).strip()
        tsite = str(raw_trailer.get("site") or "youtube").strip().lower()
        tthumb = str(raw_trailer.get("thumbnail") or "").strip()
        if tid:
            turl = (
                f"https://www.youtube.com/watch?v={tid}"
                if tsite == "youtube"
                else (f"https://www.dailymotion.com/video/{tid}" if tsite == "dailymotion" else "")
            )
            trailer = {
                "id": tid,
                "site": tsite,
                "url": turl,
                "thumbnail": tthumb,
            }

    return {
        "official_sites": official_sites,
        "social_links": social_links,
        "streaming_links": streaming_links,
        "trailer": trailer,
    }


def merge_record(
    mal_id: int,
    anilist_id: int | None,
    anime_meta: dict[str, Any],
    wd_data: dict[str, Any] | None,
    al_data: dict[str, Any] | None,
    existing: dict[str, Any] | None,
) -> dict[str, Any]:
    official_sites: list[str] = []
    social_links: dict[str, list[str]] = {}
    streaming_links: list[dict[str, str]] = []
    sources: list[str] = []

    def add_official(u: str) -> None:
        if u and u not in official_sites:
            official_sites.append(u)

    def add_social(k: str, u: str) -> None:
        if not u:
            return
        lst = social_links.setdefault(k, [])
        if u not in lst:
            lst.append(u)

    trailer: dict[str, str] | None = None

    # Preserve existing AniList-derived links if we did not re-query AniList this run
    if al_data is not None:
        for u in al_data.get("official_sites", []):
            add_official(u)
        for k, urls in al_data.get("social_links", {}).items():
            for u in urls:
                add_social(k, u)
        for s in al_data.get("streaming_links", []):
            if s not in streaming_links:
                streaming_links.append(s)
        trailer = al_data.get("trailer")
        sources.append("anilist")
    elif existing is not None:
        for u in existing.get("official_sites", []):
            add_official(u)
        for k, urls in existing.get("social_links", {}).items():
            for u in urls:
                add_social(k, u)
        for s in existing.get("streaming_links", []):
            if s not in streaming_links:
                streaming_links.append(s)
        trailer = existing.get("trailer")
        for src in existing.get("sources", []):
            if src != "wikidata" and src not in sources:
                sources.append(src)

    if wd_data:
        for u in wd_data.get("official_sites", []):
            add_official(u)
        for u in wd_data.get("twitter", []):
            add_social("twitter", u)
        for u in wd_data.get("youtube", []):
            add_social("youtube", u)
        if "wikidata" not in sources:
            sources.append("wikidata")

    return {
        "mal_id": mal_id,
        "anilist_id": anilist_id,
        "title": anime_meta.get("title_english") or anime_meta.get("title_romaji") or "",
        "status": anime_meta.get("status"),
        "official_sites": official_sites,
        "social_links": social_links,
        "streaming_links": streaming_links,
        "trailer": trailer,
        "sources": sources,
        "last_checked_at": utc_now_iso() if (al_data is not None or existing is None) else existing.get("last_checked_at", utc_now_iso()),
    }


def save_outputs(records: dict[str, dict[str, Any]], total_source: int) -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    # Sort deterministically by integer mal_id for clean git diffs
    ordered = {
        k: records[k]
        for k in sorted(records.keys(), key=lambda x: int(x) if x.isdigit() else 0)
    }

    tmp_json = DATA_DIR / "official_links.json.tmp"
    with tmp_json.open("w", encoding="utf-8") as f:
        json.dump(ordered, f, ensure_ascii=False, separators=(",", ":"))
    tmp_json.replace(OUTPUT_JSON)

    tmp_gz = DATA_DIR / "official_links.json.gz.tmp"
    with gzip.open(tmp_gz, "wt", encoding="utf-8") as f:
        json.dump(ordered, f, ensure_ascii=False, separators=(",", ":"))
    tmp_gz.replace(OUTPUT_GZ)

    with_official = sum(1 for r in ordered.values() if r.get("official_sites"))
    with_social = sum(1 for r in ordered.values() if r.get("social_links"))
    with_streaming = sum(1 for r in ordered.values() if r.get("streaming_links"))
    with_trailer = sum(1 for r in ordered.values() if r.get("trailer"))
    with_any = sum(
        1
        for r in ordered.values()
        if r.get("official_sites") or r.get("social_links") or r.get("streaming_links") or r.get("trailer")
    )

    stats = {
        "updated_at": utc_now_iso(),
        "source_total_anime": total_source,
        "tracked_anime": len(ordered),
        "with_official_site": with_official,
        "with_social_links": with_social,
        "with_streaming_links": with_streaming,
        "with_trailer": with_trailer,
        "with_any_link": with_any,
    }
    with STATS_JSON.open("w", encoding="utf-8") as f:
        json.dump(stats, f, indent=2)


def chunked(items: list[Any], size: int) -> list[list[Any]]:
    return [items[i : i + size] for i in range(0, len(items), size)]


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(line_buffering=True)

    parser = argparse.ArgumentParser(description="Sync anime official links")
    parser.add_argument("--limit", type=int, default=0, help="Limit total anime processed (for testing)")
    parser.add_argument("--force", action="store_true", help="Re-fetch all anime from AniList")
    parser.add_argument(
        "--retry-empty",
        type=int,
        default=250,
        help="On incremental daily runs, re-check up to N entries with no links older than 30 days",
    )
    args = parser.parse_args()

    source_list = fetch_source_anime(SOURCE_URL)
    if args.limit > 0:
        source_list = source_list[: args.limit]
        print(f"      [--limit={args.limit}] Processing subset of {len(source_list)} anime.")

    existing_records = load_existing_links()
    is_initial_run = len(existing_records) == 0 or args.force
    wd_by_mal, wd_by_al = fetch_wikidata_map()

    source_by_mal: dict[int, dict[str, Any]] = {}
    to_fetch_by_al: list[tuple[int, int]] = []  # (mal_id, anilist_id)
    to_fetch_by_mal: list[int] = []
    stale_candidates: list[tuple[int, int | None]] = []

    now = datetime.now(timezone.utc)

    for item in source_list:
        mal_id = item.get("mal_id")
        if mal_id is None:
            continue
        mal_id = int(mal_id)
        if mal_id in source_by_mal:
            continue
        anilist_id = int(item["anilist_id"]) if item.get("anilist_id") else None
        source_by_mal[mal_id] = item

        key = str(mal_id)
        prev = existing_records.get(key)
        status = (item.get("status") or "").lower()

        needs_fetch = False
        if is_initial_run or prev is None:
            needs_fetch = True
        elif status in ("currently_airing", "not_yet_aired"):
            needs_fetch = True
        elif not prev.get("official_sites") and not prev.get("social_links"):
            checked = parse_iso(prev.get("last_checked_at"))
            if checked and (now - checked).days >= 30:
                stale_candidates.append((mal_id, anilist_id))

        if needs_fetch:
            if anilist_id:
                to_fetch_by_al.append((mal_id, anilist_id))
            else:
                to_fetch_by_mal.append(mal_id)

    # Add up to --retry-empty stale entries on incremental daily runs
    if not is_initial_run and args.retry_empty > 0 and stale_candidates:
        for mal_id, anilist_id in stale_candidates[: args.retry_empty]:
            if anilist_id:
                to_fetch_by_al.append((mal_id, anilist_id))
            else:
                to_fetch_by_mal.append(mal_id)

    print(
        f"[3/4] Sync plan -> existing={len(existing_records):,}, "
        f"anilist_id_queue={len(to_fetch_by_al):,}, mal_only_queue={len(to_fetch_by_mal):,}"
    )

    # Start with existing records merged with fresh Wikidata links
    updated_records: dict[str, dict[str, Any]] = dict(existing_records)
    for mal_id, meta in source_by_mal.items():
        key = str(mal_id)
        al_id = int(meta["anilist_id"]) if meta.get("anilist_id") else None
        wd = wd_by_mal.get(mal_id) or (wd_by_al.get(al_id) if al_id else None)
        if key in updated_records:
            updated_records[key] = merge_record(mal_id, al_id, meta, wd, None, updated_records[key])
        elif wd:
            updated_records[key] = merge_record(mal_id, al_id, meta, wd, None, None)

    al_id_to_mals: dict[int, list[int]] = {}
    unique_al_ids: list[int] = []
    for mal_id, al_id in to_fetch_by_al:
        if al_id not in al_id_to_mals:
            al_id_to_mals[al_id] = []
            unique_al_ids.append(al_id)
        if mal_id not in al_id_to_mals[al_id]:
            al_id_to_mals[al_id].append(mal_id)

    al_batches = chunked(unique_al_ids, 50)
    mal_batches = chunked(list(dict.fromkeys(to_fetch_by_mal)), 50)
    total_batches = len(al_batches) + len(mal_batches)
    done_batches = 0

    for batch in al_batches:
        done_batches += 1
        media_list = anilist_post(ANILIST_QUERY_BY_ID, {"ids": batch})
        returned_al_ids: set[int] = set()

        for m in media_list:
            al_id = int(m["id"])
            returned_al_ids.add(al_id)
            target_mals = list(al_id_to_mals.get(al_id, []))
            if not target_mals and m.get("idMal"):
                target_mals = [int(m["idMal"])]
            al_norm = normalize_anilist_links(m)
            for mal_id in target_mals:
                if mal_id not in source_by_mal:
                    continue
                meta = source_by_mal[mal_id]
                wd = wd_by_mal.get(mal_id) or wd_by_al.get(al_id)
                updated_records[str(mal_id)] = merge_record(
                    mal_id, al_id, meta, wd, al_norm, updated_records.get(str(mal_id))
                )

        # Mark queried IDs with no AniList response as checked so we don't loop forever
        for al_id in batch:
            if al_id not in returned_al_ids:
                for mal_id in al_id_to_mals.get(al_id, []):
                    meta = source_by_mal[mal_id]
                    wd = wd_by_mal.get(mal_id) or wd_by_al.get(al_id)
                    updated_records[str(mal_id)] = merge_record(
                        mal_id,
                        al_id,
                        meta,
                        wd,
                        {"official_sites": [], "social_links": {}, "streaming_links": []},
                        updated_records.get(str(mal_id)),
                    )

        if done_batches % 10 == 0 or done_batches == total_batches:
            print(f"      Progress: {done_batches}/{total_batches} batches synced.")
        if done_batches % 25 == 0 or done_batches == total_batches:
            print(f"      Saving checkpoint ({len(updated_records):,} records) ...")
            save_outputs(updated_records, len(source_by_mal))

    for batch in mal_batches:
        done_batches += 1
        media_list = anilist_post(ANILIST_QUERY_BY_MAL, {"malIds": batch})
        returned_mal_ids: set[int] = set()

        for m in media_list:
            if not m.get("idMal"):
                continue
            mal_id = int(m["idMal"])
            returned_mal_ids.add(mal_id)
            if mal_id not in source_by_mal:
                continue
            al_id = int(m["id"])
            meta = source_by_mal[mal_id]
            wd = wd_by_mal.get(mal_id) or wd_by_al.get(al_id)
            al_norm = normalize_anilist_links(m)
            updated_records[str(mal_id)] = merge_record(
                mal_id, al_id, meta, wd, al_norm, updated_records.get(str(mal_id))
            )

        for mal_id in batch:
            if mal_id not in returned_mal_ids:
                meta = source_by_mal[mal_id]
                al_id = int(meta["anilist_id"]) if meta.get("anilist_id") else None
                wd = wd_by_mal.get(mal_id)
                updated_records[str(mal_id)] = merge_record(
                    mal_id,
                    al_id,
                    meta,
                    wd,
                    {"official_sites": [], "social_links": {}, "streaming_links": []},
                    updated_records.get(str(mal_id)),
                )

        if done_batches % 10 == 0 or done_batches == total_batches:
            print(f"      Progress: {done_batches}/{total_batches} batches synced.")
        if done_batches % 25 == 0 or done_batches == total_batches:
            print(f"      Saving checkpoint ({len(updated_records):,} records) ...")
            save_outputs(updated_records, len(source_by_mal))

    print("[4/4] Writing final dataset & stats ...")
    save_outputs(updated_records, len(source_by_mal))
    print("      Done.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
