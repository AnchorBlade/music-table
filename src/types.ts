export type Provider = "netease" | "discogs";

export interface MusicItem {
  provider: Provider;
  kind: string;
  id: string;
  title: string;
  artists: string[];
  album?: string;
  albumId?: string;
  year?: string;
  company?: string;
  coverUrl?: string;
  thumbUrl?: string;
  sourceUrl?: string;
  genres?: string[];
  styles?: string[];
  formats?: string[];
  labels?: string[];
  durationMs?: number;
  size?: number;
}

export interface CellSource {
  provider: Provider;
  kind: string;
  id: string;
  url?: string;
}

export interface CellExtra {
  album?: string;
  albumId?: string;
  year?: string;
  company?: string;
  label?: string;
  genres?: string[];
  styles?: string[];
  discogsId?: string;
  discogsUrl?: string;
}

export interface MusicCell {
  id: string;
  header: string;
  primary: string;
  secondary: string;
  coverUrl?: string;
  coverLocal?: string;
  source?: CellSource;
  extra?: CellExtra;
}

export type TextAlign = "left" | "center" | "right";

export interface MusicDoc {
  version: 1;
  meta: {
    mainTitle: string;
    subtitle: string;
    mainTitleAlign?: TextAlign;
    subtitleAlign?: TextAlign;
  };
  layout: { rows: number; cols: number };
  cells: MusicCell[];
}
