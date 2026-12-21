// The inline panel shown inside a split page: a header describing the cited
// work, and a body holding a nested DocumentView (or a message).
import type { BibEntry } from "../citations/bibliography";
import { div } from "./PageView";

export interface PanelAction {
  label: string;
  title?: string;
  href?: string;
  /** Gets the action's element, e.g. to say "Copied". */
  onClick?(el: HTMLElement): void;
}

export interface InlinePanelOptions {
  height: number;
  /** x (CSS px from the panel's left edge) of the dot under the citation. */
  notchX: number;
  /** What the panel holds, shown before the title: "Cited", "Figure"… */
  tag: string;
  onClose(): void;
  onResize(height: number): void;
}

export class InlinePanel {
  readonly el = div("inline-panel");
  readonly body = div("inline-body");
  private progress = div("inline-progress");
  private header!: HTMLDivElement;
  private grip!: HTMLDivElement;
  private tag = document.createElement("span");
  private label = document.createElement("span");
  private title = document.createElement("span");
  private status = document.createElement("span");
  private actions = div("inline-actions");
  private stepper = div("inline-stepper");
  private height: number;
  private animation?: { frame: number; done(): void };

  constructor(private opts: InlinePanelOptions) {
    this.height = opts.height;
    this.el.style.height = "0px";
    this.setNotch(opts.notchX);
    this.progress.hidden = true;

    const header = (this.header = div("inline-header"));
    this.tag.className = "inline-tag";
    this.tag.textContent = opts.tag;
    this.label.className = "inline-label";
    this.title.className = "inline-title";
    this.status.className = "inline-status";
    this.title.addEventListener("click", () => header.classList.toggle("expanded"));
    const close = button("×", "Close (Esc)", () => opts.onClose());
    close.classList.add("inline-close");
    header.append(this.tag, this.label, this.title, this.stepper, this.status, this.actions, close);

    const grip = (this.grip = div("inline-resize"));
    grip.title = "Drag to resize";
    grip.addEventListener("pointerdown", (e) => this.startResize(e, grip));

    // The dot sits on the panel's top edge, half above it, so clipping
    // happens on an inner element rather than on the panel itself.
    const clip = div("inline-clip");
    clip.append(header, this.progress, this.body, grip);
    this.el.append(clip);
  }

  setNotch(x: number) {
    this.el.style.setProperty("--notch-x", `${x}px`);
  }

  setEntry(entry: BibEntry | null, fallback: string) {
    this.label.textContent = entry?.label ? `[${entry.label}]` : "";
    this.title.textContent = entry?.text ?? fallback;
    this.title.title = entry?.text ?? fallback;
  }

  setStatus(text: string, kind: "busy" | "ok" | "warn" = "ok") {
    this.status.textContent = text;
    this.status.dataset.kind = kind;
  }

  /** Download progress, 0 to 1; null hides the bar. */
  setProgress(fraction: number | null) {
    this.progress.hidden = fraction === null;
    if (fraction !== null) this.progress.style.setProperty("--progress", String(Math.min(1, fraction)));
  }

  /**
   * "‹ 2 of 5 ›": steps through the places in the document citing the same
   * reference. Hidden when `total` is 1.
   */
  setStepper(index: number, total: number, step: (by: 1 | -1) => void) {
    if (total < 2) return void this.stepper.replaceChildren();
    const arrow = (text: string, by: 1 | -1, title: string) => button(text, title, () => step(by));
    const count = document.createElement("span");
    count.textContent = `${index + 1} of ${total}`;
    count.title = "Places in this paper citing this reference";
    this.stepper.replaceChildren(arrow("‹", -1, "Previous place citing it"), count, arrow("›", 1, "Next place citing it"));
  }

  /** Links (`href`) open in a new tab; others run `onClick`. */
  setActions(actions: PanelAction[]) {
    this.actions.replaceChildren(
      ...actions.map(({ label, href, onClick, title }) => {
        const a = document.createElement("a");
        a.textContent = label;
        if (title) a.title = title;
        if (href) {
          a.href = href;
          a.target = "_blank";
          a.rel = "noopener";
        } else {
          a.href = "#";
          a.addEventListener("click", (e) => {
            e.preventDefault();
            onClick?.(a);
          });
        }
        return a;
      }),
    );
  }

  /** Replaces the body with a message and shrinks the panel to fit it. */
  showMessage(html: string) {
    const msg = div("inline-message");
    msg.innerHTML = html;
    this.body.replaceChildren(msg);
    // Measured from the fixed parts: the panel may still be growing.
    const chrome = this.header.offsetHeight + this.grip.offsetHeight;
    void this.animate(Math.min(this.height, chrome + msg.scrollHeight));
  }

  /**
   * Animates the panel's height to `to` while `onFrame` receives the eased
   * progress, so the caller can scroll in step with the growing panel.
   */
  animate(to: number, onFrame?: (progress: number) => void, duration = 220): Promise<void> {
    // A new animation supersedes a running one, which counts as finished.
    if (this.animation) {
      cancelAnimationFrame(this.animation.frame);
      this.animation.done();
    }
    const from = this.el.offsetHeight;
    const start = performance.now();
    const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
    return new Promise((resolve) => {
      const frame = (now: number) => {
        const t = reduceMotion ? 1 : Math.min(1, (now - start) / duration);
        const eased = 1 - (1 - t) ** 3;
        this.el.style.height = `${from + (to - from) * eased}px`;
        onFrame?.(eased);
        if (t < 1) this.animation = { frame: requestAnimationFrame(frame), done: resolve };
        else {
          this.animation = undefined;
          resolve();
        }
      };
      this.animation = { frame: requestAnimationFrame(frame), done: resolve };
    });
  }

  private startResize(e: PointerEvent, grip: HTMLElement) {
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    const startY = e.clientY;
    const startHeight = this.el.offsetHeight;
    this.el.classList.add("resizing");
    const move = (ev: PointerEvent) => {
      this.height = Math.max(160, startHeight + ev.clientY - startY);
      this.el.style.height = `${this.height}px`;
    };
    const up = () => {
      grip.removeEventListener("pointermove", move);
      this.el.classList.remove("resizing");
      this.opts.onResize(this.height);
    };
    grip.addEventListener("pointermove", move);
    grip.addEventListener("pointerup", up, { once: true });
    grip.addEventListener("pointercancel", up, { once: true });
  }
}

function button(text: string, title: string, onClick: () => void) {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = text;
  b.title = title;
  b.addEventListener("click", onClick);
  return b;
}
