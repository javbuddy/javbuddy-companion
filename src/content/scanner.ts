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

/**
 * At most this many different codes are looked up per page. A page could otherwise write every code there is into
 * itself and read the chips' colours back, learning the whole library.
 */
export const MAX_CODES_PER_PAGE = 1000;
/** Mutations are batched: a scan runs this long after the last one... */
const DEBOUNCE_MS = 400;
/** ...but no later than this after the first, so a page that never stops changing still gets scanned. */
const MAX_WAIT_MS = 1500;

interface Occurrence {
  node: Text;
  match: CodeMatch;
  raw: string;
}

/**
 * What decorating one of the page's text nodes created: the node itself (`origin`) keeps the text before the first
 * code, and `created` holds, in document order, the chips and the text nodes split off after each one. Kept so the
 * page's text can be put back exactly: no normalize(), which would also merge the page's own adjacent text nodes.
 */
interface Group {
  origin: Text;
  created: Node[];
}

type Statuses = { ok: true; value: CodeInfo[] } | { ok: false; error: string };

export interface ScannerDeps {
  getStatuses(codes: string[], refresh?: boolean): Promise<Statuses>;
  add(code: string): Promise<{ ok: true; value: CodeInfo } | { ok: false; error: string }>;
  poster(code: string): Promise<string | null>;
  report(summary: PageSummary): void;
}

export class Scanner {
  private readonly seen = new WeakSet<Text>();
  private readonly infos = new Map<string, CodeInfo>();
  private readonly marks = new Map<string, Set<HTMLElement>>();
  /** Which code a chip is for. Not in the chip's attributes, where the page could read it. */
  private readonly lookup = new WeakMap<HTMLElement, string>();
  /** Decorated text nodes, by origin; and every node we created (chips, split-off text), to its group. */
  private readonly groups = new Map<Text, Group>();
  private readonly owner = new WeakMap<Node, Group>();
  /** Codes on the page, in first-seen order. */
  private readonly onPage = new Set<string>();
  private readonly card: Card;
  private observer: MutationObserver | null = null;
  private pending = new Set<Node>();
  private flushTimer: number | undefined;
  private firstPendingAt = 0;
  private destroyed = false;
  lastError: string | null = null;

  constructor(
    private prefs: Prefs,
    private readonly deps: ScannerDeps,
  ) {
    this.card = new Card(
      {
        add: async (code) => {
          const result = await deps.add(code);
          if (this.destroyed) return { ok: false, error: 'The page was rescanned.' };
          if (!result.ok) return result;
          this.apply([result.value]);
          void this.refreshOthers(code);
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
    if (!this.card.pinned || !e.isTrusted) return;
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
    if (this.destroyed) return;
    const all = roots.flatMap((r) => this.collect(r));
    // Past the cap, codes the page doesn't already show are left alone.
    const occurrences = all.filter((o) => {
      if (this.onPage.has(o.match.code)) return true;
      if (this.onPage.size >= MAX_CODES_PER_PAGE) return false;
      this.onPage.add(o.match.code);
      return true;
    });
    if (occurrences.length === 0) return;
    const codes = [...new Set(occurrences.map((o) => o.match.code))];

    const missing = codes.filter((c) => !this.infos.has(c));
    if (missing.length > 0) {
      const result = await this.deps.getStatuses(missing);
      if (this.destroyed) return;
      if (!result.ok) {
        this.lastError = result.error;
        // Let these nodes be scanned again later (e.g. after the options are filled in and the page rescanned).
        occurrences.forEach((o) => this.seen.delete(o.node));
        missing.forEach((c) => this.onPage.delete(c));
        return;
      }
      this.lastError = null;
      result.value.forEach((info, i) => this.infos.set(missing[i]!, info));
    }
    this.quietly(() => this.decorate(occurrences));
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
    if (root instanceof Element && !this.acceptable(root)) return occurrences;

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

  /** Whether the node and all its ancestors may be scanned. */
  private acceptable(node: Node): boolean {
    for (let el = node instanceof Element ? node : node.parentElement; el; el = el.parentElement) {
      if (this.skipElement(el)) return false;
    }
    return true;
  }

  /**
   * Runs our own DOM changes without the observer seeing them: records already queued (the page's) are handled first,
   * and the ones our change produced are dropped. Nothing else runs in between, so none of the page's are lost.
   */
  private quietly(change: () => void): void {
    const queued = this.observer?.takeRecords() ?? [];
    if (queued.length > 0) this.onMutations(queued);
    change();
    this.observer?.takeRecords();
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
      const parent = node.parentNode;
      if (!node.isConnected || !parent || this.groups.has(node) || this.owner.has(node)) continue;
      list.sort((a, b) => b.match.index - a.match.index);
      const created: Node[] = [];
      for (const { match, raw } of list) {
        const end = match.index + match.length;
        if (node.data.slice(match.index, end) !== raw) continue; // the page changed the text meanwhile
        const info = this.infos.get(match.code);
        if (!info || !isMarked(info, this.prefs.untrackedMode)) continue;
        // node keeps the text before the code, `code` holds the code, `after` the rest.
        const after = node.splitText(end);
        const code = node.splitText(match.index);
        const mark = createMark(info, this.prefs.untrackedMode);
        parent.insertBefore(mark, code);
        mark.append(code);
        this.lookup.set(mark, match.code);
        this.wire(mark);
        const set = this.marks.get(match.code) ?? new Set();
        set.add(mark);
        this.marks.set(match.code, set);
        created.unshift(mark, after);
        for (const n of [after, code]) this.seen.add(n);
      }
      if (created.length === 0) continue;
      const group: Group = { origin: node, created };
      this.groups.set(node, group);
      for (const n of created) {
        this.owner.set(n, group);
        if (n instanceof HTMLElement) n.childNodes.forEach((c) => this.owner.set(c, group));
      }
    }
  }

  /**
   * Takes a group's chips out again. `merge`: their text goes back into the origin node, as it was before we split
   * it. Otherwise the page has rewritten the origin node itself, and our split-off copies of its old text just go.
   */
  private restore(group: Group, merge: boolean, parent: Node | null = group.origin.parentNode): void {
    this.groups.delete(group.origin);
    let text = '';
    for (const n of group.created) {
      this.owner.delete(n);
      if (n instanceof HTMLElement) n.childNodes.forEach((c) => this.owner.delete(c));
      // Only what is still where we put it; anything the page has moved is the page's business now.
      if (!parent || n.parentNode !== parent) continue;
      text += n.textContent ?? '';
      parent.removeChild(n);
      if (n instanceof HTMLElement) this.forgetMark(n);
    }
    if (merge && text && group.origin.parentNode) group.origin.data += text;
  }

  private forgetMark(mark: HTMLElement): void {
    const code = this.lookup.get(mark);
    if (code) this.marks.get(code)?.delete(mark);
    this.lookup.delete(mark);
    if (this.card.anchorElement === mark) this.card.hide();
  }

  private wire(mark: HTMLElement): void {
    mark.addEventListener('mouseenter', (e) => {
      if (!e.isTrusted) return;
      const current = this.infos.get(this.lookup.get(mark) ?? '');
      if (current && !this.card.pinned) this.card.scheduleShow(mark, current);
    });
    mark.addEventListener('mouseleave', (e) => e.isTrusted && this.card.scheduleHide());
    mark.addEventListener('click', (e) => {
      // Only the user's own clicks: a page script's click() must not open (or act through) the card.
      if (!e.isTrusted) return;
      // Inside a link the code is still the link: a click follows it, and the card is there on hover.
      if (mark.closest('a[href]')) return;
      e.preventDefault();
      e.stopPropagation();
      this.activate(mark);
    });
  }

  private activate(host: HTMLElement): void {
    const info = this.infos.get(this.lookup.get(host) ?? '');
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

  /**
   * After an add, other codes on the page may now match the new movie too (another spelling of the same code), so the
   * untracked and deleted ones are asked again, past the cache.
   */
  private async refreshOthers(added: string): Promise<void> {
    const codes = [...this.onPage].filter((c) => {
      const s = this.infos.get(c)?.status;
      return c.toUpperCase() !== added.toUpperCase() && (s === 'untracked' || s === 'deleted');
    });
    if (codes.length === 0) return;
    const result = await this.deps.getStatuses(codes, true);
    if (this.destroyed || !result.ok) return;
    const changed = result.value.filter((info, i) => this.infos.get(codes[i]!)?.status !== info.status);
    if (changed.length > 0) this.apply(changed);
  }

  /** Codes still on the page: a code whose every chip the page has since removed no longer counts. */
  private present(): string[] {
    return [...this.onPage].filter((code) => {
      const marks = this.marks.get(code);
      if (!marks) return true; // never had a chip (untracked codes in 'hidden' mode)
      for (const m of marks) if (m.isConnected) return true;
      return false;
    });
  }

  private report(): void {
    const byStatus: PageSummary['byStatus'] = {};
    let total = 0;
    for (const code of this.present()) {
      const info = this.infos.get(code);
      if (!info) continue;
      total++;
      byStatus[info.status] = (byStatus[info.status] ?? 0) + 1;
    }
    this.deps.report({ total, byStatus });
  }

  pageCodes(): CodeInfo[] {
    return this.present()
      .map((c) => this.infos.get(c))
      .filter((i): i is CodeInfo => !!i);
  }

  /**
   * Watch for content added or changed later (infinite scroll, SPA navigation, frameworks rewriting text in place).
   * Started before the first scan, so nothing that changes while that scan waits for its answer is missed.
   */
  observe(): void {
    if (this.destroyed || this.observer) return;
    this.observer = new MutationObserver((mutations) => this.onMutations(mutations));
    this.observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  }

  private onMutations(mutations: MutationRecord[]): void {
    if (this.destroyed) return;
    let changedOurs = false;
    for (const m of mutations) {
      if (m.type === 'childList') {
        m.addedNodes.forEach((n) => {
          if (n instanceof Element && (n.hasAttribute(MARK_ATTR) || n.hasAttribute(CARD_ATTR))) return;
          if (n.nodeType === Node.TEXT_NODE && this.seen.has(n as Text)) return;
          this.pending.add(n);
        });
        m.removedNodes.forEach((n) => {
          // The page took out a text node we had split: the pieces we added after it must not stay behind. If it moved
          // the node rather than deleting it, their text goes back into it.
          const group = n.nodeType === Node.TEXT_NODE ? this.groups.get(n as Text) : undefined;
          if (!group) return;
          this.restore(group, true, m.target);
          changedOurs = true;
          this.seen.delete(group.origin);
          this.pending.add(group.origin); // scanned again if it is still (or now elsewhere) on the page
        });
      } else if (m.type === 'characterData' && m.target.nodeType === Node.TEXT_NODE) {
        const target = m.target as Text;
        const group = this.groups.get(target) ?? this.owner.get(target);
        if (group) {
          // Text we decorated was rewritten in place. The page rewrote its own node: drop our split-off copies of the
          // old text. It wrote into one of ours: put the pieces back together first. Then scan the result afresh.
          this.restore(group, group.origin !== target);
          changedOurs = true;
          this.seen.delete(group.origin);
          this.pending.add(group.origin);
        } else {
          this.seen.delete(target);
          this.pending.add(target);
        }
      }
    }
    if (changedOurs) {
      this.observer?.takeRecords(); // our own removals, just made
      this.report();
    }
    if (this.pending.size > 0) this.schedule();
  }

  private schedule(): void {
    const now = Date.now();
    if (this.flushTimer === undefined) this.firstPendingAt = now;
    else window.clearTimeout(this.flushTimer);
    const delay = Math.max(0, Math.min(DEBOUNCE_MS, this.firstPendingAt + MAX_WAIT_MS - now));
    this.flushTimer = window.setTimeout(() => this.flush(), delay);
  }

  private flush(): void {
    this.flushTimer = undefined;
    const nodes = [...this.pending].filter((n) => n.isConnected);
    this.pending.clear();
    // One batch for everything that arrived, so one request.
    const roots = nodes.filter((n) => !nodes.some((other) => other !== n && other.contains(n)));
    if (roots.length > 0) void this.scanMany(roots);
  }

  /** Remove every chip and the card, and forget all state (before a rescan or when the extension goes away). */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.observer?.disconnect();
    this.observer = null;
    window.clearTimeout(this.flushTimer);
    this.card.hide();
    // Unwrap the chips and put their text back into the page's own text nodes, as they were.
    for (const group of [...this.groups.values()]) this.restore(group, true);
    // Chips the page has moved away from their origin (rare): unwrap them where they are.
    for (const set of this.marks.values()) set.forEach((mark) => removeMark(mark));
    this.marks.clear();
    document.removeEventListener('keydown', this.onKeyDown, true);
    document.removeEventListener('click', this.onDocumentClick, true);
  }
}
