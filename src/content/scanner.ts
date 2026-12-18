import { findCodes, mightContainCode, type CodeMatch } from '@/lib/codes';
import type { CodeInfo, PageSummary } from '@/lib/messages';
import type { Prefs } from '@/lib/settings';
import { CARD_ATTR, Card, MARK_ATTR, createMark, isMarked, removeMark, updateMark } from './ui';

/**
 * Finds codes in the page, asks the background for all their statuses in one batch, and turns each occurrence into a
 * tinted chip. The page's own elements are never replaced: the code's text node is split out and wrapped in a span,
 * and the text itself stays the page's.
 */

const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'INPUT', 'SELECT', 'OPTION', 'TEMPLATE', 'IFRAME', 'SVG', 'CANVAS']);

interface Occurrence {
  node: Text;
  match: CodeMatch;
  raw: string;
}

export interface ScannerDeps {
  getStatuses(codes: string[]): Promise<{ ok: true; value: CodeInfo[] } | { ok: false; error: string }>;
  add(code: string): Promise<{ ok: true; value: CodeInfo } | { ok: false; error: string }>;
  poster(code: string): Promise<string | null>;
  report(summary: PageSummary): void;
}

export class Scanner {
  private readonly seen = new WeakSet<Text>();
  private readonly infos = new Map<string, CodeInfo>();
  private readonly marks = new Map<string, Set<HTMLElement>>();
  /** Codes on the page, in first-seen order. */
  private readonly onPage = new Set<string>();
  private readonly card: Card;
  private observer: MutationObserver | null = null;
  private pending = new Set<Node>();
  private flushTimer: number | undefined;
  lastError: string | null = null;

  constructor(
    private prefs: Prefs,
    private readonly deps: ScannerDeps,
  ) {
    this.card = new Card(
      {
        add: async (code) => {
          const result = await deps.add(code);
          if (!result.ok) return result;
          this.apply([result.value]);
          return { ok: true, info: result.value };
        },
        poster: (code) => deps.poster(code),
      },
      () => this.prefs.readOnly,
    );
    document.addEventListener('keydown', this.onKeyDown, true);
    document.addEventListener('click', this.onDocumentClick, true);
  }

  private readonly onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') this.card.hide();
  };

  private readonly onDocumentClick = (e: MouseEvent) => {
    if (!this.card.pinned) return;
    const path = e.composedPath();
    if (path.some((n) => n instanceof HTMLElement && (n.hasAttribute(CARD_ATTR) || n.hasAttribute(MARK_ATTR)))) return;
    this.card.hide();
  };

  /** Scan a subtree: collect occurrences now, decorate once the statuses arrive. */
  scan(root: Node): Promise<void> {
    return this.scanMany([root]);
  }

  /** Scan several subtrees with one status request for all of them. */
  private async scanMany(roots: Node[]): Promise<void> {
    const occurrences = roots.flatMap((r) => this.collect(r));
    if (occurrences.length === 0) return;
    const codes = [...new Set(occurrences.map((o) => o.match.code))];
    codes.forEach((c) => this.onPage.add(c));

    const missing = codes.filter((c) => !this.infos.has(c));
    if (missing.length > 0) {
      const result = await this.deps.getStatuses(missing);
      if (!result.ok) {
        this.lastError = result.error;
        // Let these nodes be scanned again later (e.g. after the options are filled in and the page rescanned).
        occurrences.forEach((o) => this.seen.delete(o.node));
        codes.forEach((c) => this.onPage.delete(c));
        return;
      }
      this.lastError = null;
      result.value.forEach((info, i) => this.infos.set(missing[i]!, info));
    }
    this.decorate(occurrences);
    this.report();
  }

  private collect(root: Node): Occurrence[] {
    const occurrences: Occurrence[] = [];
    const visit = (node: Text) => {
      if (this.seen.has(node)) return;
      this.seen.add(node);
      const text = node.data;
      if (!mightContainCode(text)) return;
      for (const match of findCodes(text, this.prefs)) {
        occurrences.push({ node, match, raw: text.slice(match.index, match.index + match.length) });
      }
    };

    if (root.nodeType === Node.TEXT_NODE) {
      if (this.acceptable(root as Text)) visit(root as Text);
      return occurrences;
    }
    if (!(root instanceof Element) && !(root instanceof Document) && !(root instanceof DocumentFragment)) return occurrences;
    if (root instanceof Element && this.skipElement(root)) return occurrences;

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => {
        if (node.nodeType === Node.ELEMENT_NODE) {
          return this.skipElement(node as Element) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    for (let n = walker.nextNode(); n; n = walker.nextNode()) visit(n as Text);
    return occurrences;
  }

  private skipElement(el: Element): boolean {
    return (
      SKIP_TAGS.has(el.tagName.toUpperCase()) ||
      el.hasAttribute(MARK_ATTR) ||
      el.hasAttribute(CARD_ATTR) ||
      (el instanceof HTMLElement && el.isContentEditable)
    );
  }

  private acceptable(node: Text): boolean {
    for (let el = node.parentElement; el; el = el.parentElement) {
      if (this.skipElement(el)) return false;
    }
    return true;
  }

  private decorate(occurrences: Occurrence[]): void {
    // Per node, right to left, so earlier offsets stay valid after each split.
    const byNode = new Map<Text, Occurrence[]>();
    for (const o of occurrences) {
      const list = byNode.get(o.node) ?? [];
      list.push(o);
      byNode.set(o.node, list);
    }
    for (const [node, list] of byNode) {
      if (!node.isConnected || !node.parentNode) continue;
      list.sort((a, b) => b.match.index - a.match.index);
      for (const { match, raw } of list) {
        const end = match.index + match.length;
        if (node.data.slice(match.index, end) !== raw) continue; // the page changed the text meanwhile
        const info = this.infos.get(match.code);
        if (!info || !isMarked(info, this.prefs.untrackedMode)) continue;
        // node keeps the text before the code, `code` holds the code, `after` the rest.
        const after = node.splitText(end);
        const code = node.splitText(match.index);
        this.seen.add(after);
        this.seen.add(code);
        const mark = createMark(info, this.prefs.untrackedMode);
        mark.dataset.lookup = match.code;
        node.parentNode.insertBefore(mark, code);
        mark.append(code);
        this.wire(mark);
        const set = this.marks.get(match.code) ?? new Set();
        set.add(mark);
        this.marks.set(match.code, set);
      }
    }
  }

  private wire(mark: HTMLElement): void {
    mark.addEventListener('mouseenter', () => {
      const current = this.infos.get(mark.dataset.lookup ?? '');
      if (current && !this.card.pinned) this.card.scheduleShow(mark, current);
    });
    mark.addEventListener('mouseleave', () => this.card.scheduleHide());
    mark.addEventListener('click', (e) => {
      // Inside a link the code is still the link: a click follows it, and the card is there on hover.
      if (mark.closest('a[href]')) return;
      e.preventDefault();
      e.stopPropagation();
      this.activate(mark);
    });
  }

  private activate(host: HTMLElement): void {
    const info = this.infos.get(host.dataset.lookup ?? '');
    if (!info) return;
    this.card.cancelShow();
    if (this.card.pinned && this.card.anchorElement === host) this.card.hide();
    else this.card.show(host, info, true);
  }

  /** New statuses (after an add): update every chip of those codes and the open card. */
  private apply(infos: CodeInfo[]): void {
    for (const info of infos) {
      const key = [...this.infos.keys()].find((k) => k.toUpperCase() === info.code.toUpperCase()) ?? info.code;
      this.infos.set(key, info);
      for (const mark of this.marks.get(key) ?? []) {
        if (mark.isConnected) updateMark(mark, info, this.prefs.untrackedMode);
      }
      this.card.refresh(info);
    }
    this.report();
  }

  private report(): void {
    const byStatus: PageSummary['byStatus'] = {};
    let total = 0;
    for (const code of this.onPage) {
      const info = this.infos.get(code);
      if (!info) continue;
      total++;
      byStatus[info.status] = (byStatus[info.status] ?? 0) + 1;
    }
    this.deps.report({ total, byStatus });
  }

  pageCodes(): CodeInfo[] {
    return [...this.onPage].map((c) => this.infos.get(c)).filter((i): i is CodeInfo => !!i);
  }

  /** Watch for content added later (infinite scroll, SPA navigation), debounced. */
  observe(): void {
    this.observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.type === 'childList') {
          m.addedNodes.forEach((n) => {
            if (n instanceof Element && (n.hasAttribute(MARK_ATTR) || n.hasAttribute(CARD_ATTR))) return;
            if (n.nodeType === Node.TEXT_NODE && this.seen.has(n as Text)) return;
            this.pending.add(n);
          });
        } else if (m.type === 'characterData' && m.target.nodeType === Node.TEXT_NODE && !this.seen.has(m.target as Text)) {
          this.pending.add(m.target);
        }
      }
      if (this.pending.size > 0) {
        window.clearTimeout(this.flushTimer);
        this.flushTimer = window.setTimeout(() => this.flush(), 400);
      }
    });
    this.observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  }

  private flush(): void {
    const nodes = [...this.pending].filter((n) => n.isConnected);
    this.pending.clear();
    // One batch for everything that arrived, so one request.
    const roots = nodes.filter((n) => !nodes.some((other) => other !== n && other.contains(n)));
    if (roots.length > 0) void this.scanMany(roots);
  }

  /** Remove every chip and the card, and forget all state (before a rescan or when the extension goes away). */
  destroy(): void {
    this.observer?.disconnect();
    window.clearTimeout(this.flushTimer);
    this.card.hide();
    // Unwrap the chips and join the split text nodes back, leaving the page's own nodes as they were.
    const parents = new Set<Node>();
    for (const set of this.marks.values()) {
      set.forEach((mark) => {
        if (mark.parentNode) parents.add(mark.parentNode);
        removeMark(mark);
      });
    }
    parents.forEach((p) => p.normalize());
    this.marks.clear();
    document.removeEventListener('keydown', this.onKeyDown, true);
    document.removeEventListener('click', this.onDocumentClick, true);
  }
}
