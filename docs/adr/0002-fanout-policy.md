# Fan-out policy: all six providers, tiered timeouts, and a throttle on arXiv

`academic_search` fans out to all six providers in parallel. arXiv is throttled to one request
every three seconds because its Terms of Use require it, GARUDA and IEEE get a 2.5-second timeout
because they are best-effort HTML scraping and undocumented REST, and the rest get six seconds.
`isError` is reserved for results that would mislead, not for every provider that blinks.

## Considered Options

- **Four providers by default, GARUDA and IEEE opt-in**: rejected — GARUDA is the only Indonesian
  source, and this effort's domain includes Indonesian journals. Making the user remember to ask
  for it defeats the point of a fan-out.
- **Waves** (fast tier first, stop after N successes): rejected — the per-provider timeout already
  bounds latency, and waves add state for no measurable gain at this call volume.
- **No arXiv throttle**: rejected — a Terms-of-Use violation that can end in a block, for the
  provider that matters most to this domain.

## Consequences

- A second search within three seconds is slower on purpose. Do not "fix" the throttle.
- Dedup runs DOI → arXiv ID → normalized title, keeping the highest-priority provider's record and
  filling its empty fields from the others. Priority: Crossref > OpenAlex > Semantic Scholar >
  arXiv > IEEE > GARUDA.
- Retry once with a one-second backoff, and only for Crossref and OpenAlex. arXiv forbids it,
  keyless Semantic Scholar is already contended, and GARUDA/IEEE have no rate-limit contract to
  respect.
- A slow scraper can no longer hold the whole search hostage: GARUDA and IEEE surface as timeouts
  in `errors[]` instead.
