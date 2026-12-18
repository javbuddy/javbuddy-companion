import type { CodeLibraryStatus } from '@/lib/api';
import type { CodeInfo } from '@/lib/messages';
import type { UntrackedMode } from '@/lib/settings';

/**
 * The chips on codes and the hover card. The card lives in a closed shadow root; the chips carry their styles inline.
 * Every string from Javbuddy goes in as textContent, never as HTML.
 *
 * The page can read whatever we put in its DOM, so the chips hold as little as they can: no data-* attributes, and no
 * movie titles outside the card. A chip's colour shows its status (that is its job), but what the library holds beyond
 * that stays in the closed card. Only real (isTrusted) clicks act, so a page script can't press our buttons.
 */

export const MARK_ATTR = 'data-javbuddy-mark';
export const CARD_ATTR = 'data-javbuddy-card';

export const STATUS_LABEL: Record<CodeLibraryStatus, string> = {
  got: 'In library',
  wanted: 'Wanted',
  downloading: 'Downloading',
  deleted: 'Deleted',
  untracked: 'Not tracked',
};

/** Chip colours: a light tint behind the code and a darker text colour, readable on light and dark sites alike. */
const TINT: Record<CodeLibraryStatus, { bg: string; fg: string }> = {
  got: { bg: '#e3f1e4', fg: '#1e5e22' },
  wanted: { bg: '#fbefd9', fg: '#8a5200' },
  downloading: { bg: '#e1ecf9', fg: '#0f4c94' },
  deleted: { bg: '#ececec', fg: '#666666' },
  untracked: { bg: '#efefef', fg: '#555555' },
};

/**
 * Styles go inline with !important: the page's stylesheet can't be trusted to leave a plain <span> alone, and adding
 * a stylesheet of our own to the page would be a bigger footprint than the chips themselves.
 */
function setStyles(el: HTMLElement, styles: Record<string, string>): void {
  el.removeAttribute('style');
  for (const [property, value] of Object.entries(styles)) el.style.setProperty(property, value, 'important');
}

/**
 * Whether the code is drawn as a chip. Untracked codes are a chip only in 'badge' mode; in 'subtle' mode they stay
 * plain text that still opens the card on hover (to add them), and in 'hidden' mode they aren't wrapped at all.
 */
export function isMarked(info: CodeInfo, mode: UntrackedMode): boolean {
  return !(info.status === 'untracked' && mode === 'hidden');
}

/**
 * Wraps the code's own text in a chip (option B in the design): a soft tint and a status dot on the code itself,
 * nothing added next to it. The caller moves the code's text node into the returned element.
 */
export function createMark(info: CodeInfo, mode: UntrackedMode): HTMLElement {
  const mark = document.createElement('span');
  mark.setAttribute(MARK_ATTR, '');
  const dot = document.createElement('span');
  dot.setAttribute('aria-hidden', 'true');
  mark.append(dot);
  updateMark(mark, info, mode);
  return mark;
}

export function updateMark(mark: HTMLElement, info: CodeInfo, mode: UntrackedMode): void {
  const chip = info.status !== 'untracked' || mode === 'badge';
  const tint = TINT[info.status];
  setStyles(
    mark,
    chip
      ? {
          'background-color': tint.bg,
          color: tint.fg,
          'font-weight': '600',
          padding: '0 5px 0 4px',
          'border-radius': '5px',
          'white-space': 'nowrap',
          'box-decoration-break': 'clone',
          '-webkit-box-decoration-break': 'clone',
          'text-decoration': info.status === 'deleted' ? 'line-through' : 'none',
          cursor: 'pointer',
        }
      : { cursor: 'pointer', 'text-decoration': 'underline dotted rgba(127,127,127,.6)', 'text-underline-offset': '3px' },
  );
  const dot = mark.firstElementChild as HTMLElement | null;
  if (dot) {
    setStyles(
      dot,
      chip
        ? {
            display: 'inline-block',
            width: '7px',
            height: '7px',
            margin: '0 4px 0 0',
            'border-radius': '50%',
            'background-color': tint.fg,
            'vertical-align': '0.1em',
          }
        : { display: 'none' },
    );
  }
  mark.title = `Javbuddy: ${STATUS_LABEL[info.status]}`;
}

/** Takes the chip out again, leaving the code's text where it was. */
export function removeMark(mark: HTMLElement): void {
  const parent = mark.parentNode;
  if (!parent) return;
  mark.firstElementChild?.remove(); // the dot
  while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
  mark.remove();
}

function formatBytes(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(unit >= 3 ? 2 : 0)} ${units[unit]}`;
}

function mediaLine(info: CodeInfo): string | null {
  const p = info.primary;
  if (!p) return null;
  const parts = [
    p.resolution,
    p.videoCodec?.toUpperCase(),
    p.bitrateKbps ? `${(p.bitrateKbps / 1000).toFixed(1)} Mbps` : null,
    formatBytes(p.sizeBytes),
    p.vrType,
  ].filter(Boolean);
  return parts.join(' · ');
}

const CARD_CSS = `
:host { all: initial; position: fixed; z-index: 2147483647; top: 0; left: 0; }
.card {
  box-sizing: border-box; width: 320px; max-width: calc(100vw - 16px); display: flex; gap: 10px; padding: 10px;
  font: 13px/1.4 system-ui, sans-serif; color: #202124; background: #fff; border-radius: 10px;
  box-shadow: 0 6px 24px rgba(0,0,0,.25), 0 0 0 1px rgba(0,0,0,.08);
}
@media (prefers-color-scheme: dark) {
  .card { color: #e8eaed; background: #292a2d; box-shadow: 0 6px 24px rgba(0,0,0,.6), 0 0 0 1px rgba(255,255,255,.1); }
  .muted { color: #9aa0a6 !important; }
  .btn.secondary { color: #e8eaed !important; border-color: #5f6368 !important; }
}
.poster { flex: 0 0 72px; width: 72px; height: 102px; border-radius: 6px; background: #8883 center/cover no-repeat; }
.body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
.code { font-weight: 700; font-size: 14px; }
.status { display: inline-block; margin-left: 6px; padding: 1px 7px; border-radius: 9px; font-size: 11px; font-weight: 600; color: #fff; }
.got { background: #2e7d32; } .wanted { background: #b26a00; } .downloading { background: #1565c0; }
.deleted { background: #757575; } .untracked { background: #9e9e9e; }
.title { display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.muted { color: #5f6368; font-size: 12px; }
.actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 4px; }
.btn {
  all: unset; cursor: pointer; padding: 4px 10px; border-radius: 6px; font-weight: 600; font-size: 12px;
  background: #1a73e8; color: #fff;
}
.btn.secondary { background: transparent; color: #1a73e8; border: 1px solid #dadce0; }
.btn:hover { filter: brightness(1.1); }
.btn[disabled] { opacity: .5; cursor: default; }
.error { color: #c62828; font-size: 12px; }
`;

export interface CardActions {
  add(code: string): Promise<{ ok: true; info: CodeInfo } | { ok: false; error: string }>;
  poster(code: string): Promise<string | null>;
}

/** The one hover card on the page. */
export class Card {
  private host: HTMLElement | null = null;
  private root: ShadowRoot | null = null;
  private anchor: HTMLElement | null = null;
  /** The code the card is showing. */
  private code: string | null = null;
  private hideTimer: number | undefined;
  private showTimer: number | undefined;
  pinned = false;

  constructor(
    private readonly actions: CardActions,
    private readonly getReadOnly: () => boolean,
  ) {}

  get anchorElement(): HTMLElement | null {
    return this.anchor;
  }

  private ensureHost(): ShadowRoot {
    if (this.host?.isConnected && this.root) return this.root;
    this.host = document.createElement('div');
    this.host.setAttribute(CARD_ATTR, '');
    // Closed: the page can't reach into the card (its buttons, the movie's title, the poster) through host.shadowRoot.
    this.root = this.host.attachShadow({ mode: 'closed' });
    this.host.addEventListener('mouseenter', (e) => e.isTrusted && window.clearTimeout(this.hideTimer));
    this.host.addEventListener('mouseleave', (e) => e.isTrusted && this.scheduleHide());
    document.documentElement.append(this.host);
    return this.root;
  }

  scheduleShow(anchor: HTMLElement, info: CodeInfo): void {
    window.clearTimeout(this.hideTimer);
    window.clearTimeout(this.showTimer);
    this.showTimer = window.setTimeout(() => this.show(anchor, info, false), 250);
  }

  cancelShow(): void {
    window.clearTimeout(this.showTimer);
  }

  scheduleHide(): void {
    window.clearTimeout(this.showTimer);
    if (this.pinned) return;
    window.clearTimeout(this.hideTimer);
    this.hideTimer = window.setTimeout(() => this.hide(), 300);
  }

  hide(): void {
    window.clearTimeout(this.hideTimer);
    this.pinned = false;
    this.anchor = null;
    this.code = null;
    this.host?.remove();
    this.host = null;
    this.root = null;
  }

  show(anchor: HTMLElement, info: CodeInfo, pinned: boolean): void {
    window.clearTimeout(this.hideTimer);
    this.anchor = anchor;
    this.code = info.code;
    this.pinned = pinned;
    const root = this.ensureHost();
    root.replaceChildren(this.render(info));
    this.position();
    void this.actions.poster(info.matchedCode ?? info.code).then((url) => {
      if (!url || this.anchor !== anchor) return;
      const el = this.root?.querySelector<HTMLElement>('.poster');
      if (el) el.style.backgroundImage = `url("${url}")`;
    });
  }

  /** Re-renders the card if it is showing this code (after an add). */
  refresh(info: CodeInfo): void {
    if (!this.root || !this.anchor || this.code?.toUpperCase() !== info.code.toUpperCase()) return;
    this.code = info.code;
    const poster = this.root.querySelector<HTMLElement>('.poster')?.style.backgroundImage;
    this.root.replaceChildren(this.render(info));
    const el = this.root.querySelector<HTMLElement>('.poster');
    if (el && poster) el.style.backgroundImage = poster;
  }

  private position(): void {
    if (!this.host || !this.root || !this.anchor) return;
    const rect = this.anchor.getBoundingClientRect();
    const card = this.root.querySelector<HTMLElement>('.card');
    if (!card) return;
    const { offsetWidth: w, offsetHeight: h } = card;
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - w - 8));
    const below = rect.bottom + 6;
    const top = below + h > window.innerHeight - 8 ? Math.max(8, rect.top - h - 6) : below;
    this.host.style.left = `${left}px`;
    this.host.style.top = `${top}px`;
  }

  private render(info: CodeInfo): DocumentFragment {
    const frag = document.createDocumentFragment();
    const style = document.createElement('style');
    style.textContent = CARD_CSS;
    const card = el('div', 'card');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', `Javbuddy: ${info.code}`);

    const body = el('div', 'body');
    const head = el('div');
    head.append(el('span', 'code', info.matchedCode ?? info.code), el('span', `status ${info.status}`, STATUS_LABEL[info.status]));
    body.append(head);
    if (info.matchedCode && info.matchedCode.toUpperCase() !== info.code.toUpperCase()) {
      body.append(el('div', 'muted', `Found as ${info.code}`));
    }
    if (info.title) body.append(el('div', 'title', info.title));
    const media = mediaLine(info);
    if (media) body.append(el('div', 'muted', media));
    if (info.versionCount > 1) body.append(el('div', 'muted', `${info.versionCount} versions`));

    const actions = el('div', 'actions');
    if (info.webUrl) {
      actions.append(
        button(info.status === 'untracked' ? 'Preview in Javbuddy' : 'Open in Javbuddy', 'secondary', () => openTab(info.webUrl!)),
      );
    }
    if (info.jellyfinUrl) actions.append(button('Jellyfin', 'secondary', () => openTab(info.jellyfinUrl!)));
    if ((info.status === 'untracked' || info.status === 'deleted') && !this.getReadOnly()) {
      const add = button(info.status === 'deleted' ? 'Add again' : 'Add to wanted', '', async () => {
        add.setAttribute('disabled', '');
        add.textContent = 'Adding…';
        const result = await this.actions.add(info.code);
        if (!result.ok) {
          add.removeAttribute('disabled');
          add.textContent = 'Retry';
          body.querySelector('.error')?.remove();
          body.append(el('div', 'error', result.error));
        }
      });
      actions.append(add);
    }
    body.append(actions);

    card.append(el('div', 'poster'), body);
    frag.append(style, card);
    return frag;
  }
}

function el(tag: string, className = '', text?: string): HTMLElement {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}

function button(label: string, variant: string, onClick: () => void): HTMLElement {
  const b = el('button', `btn ${variant}`.trim(), label);
  b.setAttribute('type', 'button');
  b.addEventListener('click', (e) => {
    if (!e.isTrusted) return; // a script's click (the page's), not the user's
    e.preventDefault();
    e.stopPropagation();
    onClick();
  });
  return b;
}

function openTab(url: string): void {
  window.open(url, '_blank', 'noopener,noreferrer');
}
