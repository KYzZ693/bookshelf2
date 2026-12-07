// One-call runner for a publisher built only from archived Naiin pages (lib/naiinbuild.mjs):
// used by beyondmanga.mjs, dangomanga.mjs and jbook.mjs (same flags as every scraper:
// --offline, --max N, --status <agent>).
import { createRestKit } from './rest.mjs';
import { summarize } from './catalog.mjs';
import { buildFromNaiin } from './naiinbuild.mjs';

export async function runNaiinPublisher({ key, publisher, naiinIds, publisherRe, defaultType = 'manga', notes = [], seriesFix, extra = null }) {
  const kit = createRestKit({ key, publisher });
  try {
    const { series, coverCandidates, listed, pagesRead } = await buildFromNaiin({ kit, key, publisherIds: naiinIds, publisherRe, defaultType, seriesFix, status: kit.status });
    let all = series;
    if (extra) {
      // extra may return the series list, or { series, coverCandidates } to add cover candidates of its own
      const r = await extra(kit, series);
      all = Array.isArray(r) ? r : r.series;
      const refs = new Set(all.flatMap((s) => s.books.map((b) => b.ref)));
      if (!Array.isArray(r)) for (const [ref, url] of Object.entries(r.coverCandidates ?? {})) if (refs.has(ref) && !coverCandidates[ref]) coverCandidates[ref] = url;
      if (!Array.isArray(r)) pagesRead.push(...(r.pagesRead ?? []));
    }
    for (const n of notes) kit.warn(n);
    kit.warn(`Source: archived copies (web.archive.org) of naiin.com/publisher/${naiinIds.join(', ')} and its product pages; books Naiin never listed, or listed only between captures, are missing`);
    kit.warn(`no cover URL or synopsis is taken from Naiin or Phanpha: archived retailer pages are used for catalog facts only (coordinator decisions cr-4, cr-5); ${Object.keys(coverCandidates).length} unverified Phanpha image URLs are in cover_candidates for stage 3`);
    const summary = summarize(all, { naiin_products_listed: listed, archived_pages_read: pagesRead.length });
    await kit.writeOutput({
      publisher,
      key,
      source: `https://www.naiin.com/publisher/${naiinIds[0]}`,
      sources: pagesRead,
      generated_at: new Date().toISOString(),
      summary,
      warnings: kit.warnings,
      cover_candidates: coverCandidates,
      series: all,
    });
    console.log(JSON.stringify(summary, null, 1));
    kit.finish();
    return { kit, series: all, summary };
  } catch (err) {
    console.error(err);
    kit.finish();
    process.exit(1);
  }
}
