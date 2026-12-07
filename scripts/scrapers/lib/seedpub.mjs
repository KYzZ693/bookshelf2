// One-call runner for a publisher built from seed titles looked up on miimai (lib/seedbuild.mjs):
// used by negibose.mjs, boomtown.mjs, nida.mjs, jamsailn.mjs, eln.mjs (flags: --offline, --max N,
// --status <agent>). `seeds` may be a list or an async function (kit) -> list, so a builder can read
// its seed titles from a cached source page first.
import { createRestKit } from './rest.mjs';
import { summarize } from './catalog.mjs';
import { buildFromSeeds } from './seedbuild.mjs';

export async function runSeedPublisher({ key, publisher, seeds, publisherRe, defaultType = 'manga', source, sources = [], notes = [], typeFix = null }) {
  const kit = createRestKit({ key, publisher });
  try {
    kit.status({ doing: 'Collecting seed titles', series: null }, true);
    const list = typeof seeds === 'function' ? await seeds(kit) : seeds;
    const { series, found, missing } = await buildFromSeeds({ kit, key, seeds: list, publisherRe, defaultType, status: kit.status });
    if (typeFix) for (const s of series) typeFix(s);
    for (const n of notes) kit.warn(n);
    kit.warn('Volumes, authors and synopses come from miimai (user-maintained collector database, ~2015-2019): volume counts are the Thai volumes miimai knew of, not checked against the books; no ISBN, price, date or cover');
    for (const m of missing) kit.warn(`seed title not found on miimai under this publisher, left out: ${m.title} (${m.reason})`);
    const summary = summarize(series, { seed_titles: list.length, matched_on_miimai: found.length, not_found: missing.length });
    await kit.writeOutput({
      publisher,
      key,
      source,
      sources: [...new Set([source, ...sources, 'https://miimaiapp.com/'])],
      generated_at: new Date().toISOString(),
      summary,
      warnings: kit.warnings,
      matched: found,
      series,
    });
    console.log(JSON.stringify(summary, null, 1));
    kit.finish();
    return { series, found, missing };
  } catch (err) {
    console.error(err);
    kit.finish();
    process.exit(1);
  }
}
