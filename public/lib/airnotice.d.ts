export interface NoticeLine { text: string; warn: boolean }
export interface NoticeState {
  now: number; view: number[];
  air: { zoom: boolean; some: boolean; loading: boolean; error: boolean; isos: { iso: string; state: string; checked: number }[] | null; zsm: { source: string; at: number } | null };
  notam: { off: boolean; zoom: boolean; loading: boolean; error: boolean; box: number[] | null; at: number; missing: number[][]; bad: number; drawn: number; unconfirmed: number; texts: { name: string; text: string; act: string; on?: string[]; part?: boolean }[]; more: number };
}
export function noticeOf(s: NoticeState): { text: string; warn: boolean; busy: boolean; air: NoticeLine[]; notams: NoticeLine[]; airAt: string; notamAt: string; bare: { count: number; texts: unknown[] }; on: { name: string }[] };
