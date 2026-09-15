export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
  publishedAt?: string;
  score?: number;
}

export interface SearchResponse {
  provider: string;
  query: string;
  results: SearchResult[];
  answer?: string;
  error?: string;
}

export interface FetchResult {
  url: string;
  title: string;
  content: string;
  contentType: "markdown" | "text";
  error?: string;
}

export type RecencyFilter = "day" | "week" | "month" | "year";
