// Candidate metadata only. No network calls or authorization grants.
export type ApiCandidate = Readonly<{ id: string; capabilities: readonly string[]; documentation: string; status: "pending-review" }>;
const candidate = (id: string, capabilities: string[], documentation: string): ApiCandidate =>
  Object.freeze({ id, capabilities: Object.freeze(capabilities), documentation, status: "pending-review" });
export const apiCatalog: readonly ApiCandidate[] = Object.freeze([
  candidate("brasilapi", ["company", "address"], "https://brasilapi.com.br/docs"),
  candidate("receitaws", ["company"], "https://receitaws.com.br/"),
  candidate("ibge", ["demographics"], "https://servicodados.ibge.gov.br/api/docs"),
  candidate("bcb", ["economics"], "https://dadosabertos.bcb.gov.br/"),
  candidate("viacep", ["address"], "https://viacep.com.br/"),
  candidate("osm", ["geography"], "https://wiki.openstreetmap.org/wiki/API"),
  candidate("open-meteo", ["weather"], "https://open-meteo.com/en/docs"),
  candidate("open-food-facts", ["food"], "https://openfoodfacts.github.io/openfoodfacts-server/api/"),
  candidate("usda", ["nutrition"], "https://fdc.nal.usda.gov/api-guide/"),
  candidate("wikimedia", ["knowledge"], "https://api.wikimedia.org/"),
  candidate("gdelt", ["news"], "https://www.gdeltproject.org/"),
  candidate("hacker-news", ["technology"], "https://github.com/HackerNews/API"),
  candidate("github", ["code"], "https://docs.github.com/en/rest"),
  candidate("crossref", ["research"], "https://www.crossref.org/documentation/retrieve-metadata/rest-api/"),
  candidate("openalex", ["research"], "https://docs.openalex.org/"),
  candidate("google-books", ["books"], "https://developers.google.com/books"),
  candidate("musicbrainz", ["music"], "https://musicbrainz.org/doc/MusicBrainz_API"),
  candidate("itunes", ["music"], "https://developer.apple.com/library/archive/documentation/AudioVideo/Conceptual/iTuneSearchAPI/"),
  candidate("nvd", ["security"], "https://nvd.nist.gov/developers"),
  candidate("osv", ["security"], "https://google.github.io/osv.dev/"),
]);
/** Discovery only: candidates are never executable tools. */
export function discoverApiCandidates(capability: string): readonly ApiCandidate[] {
  const key = capability.trim().toLowerCase();
  return apiCatalog.filter(api => api.capabilities.includes(key));
}
