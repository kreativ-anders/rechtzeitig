import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { BrowserContext, Page as PlaywrightPage, Request as PlaywrightRequest, Response as PlaywrightResponse } from "playwright";
import { loadYaml, threshold } from "./data.ts";
import { timeoutAfter } from "./deadline.ts";
import { availableLanguages, loadLanguages } from "./lang.ts";
import { errorMessage, isWebUrl, normalize } from "./text.ts";
import { cookieKey, type Area, type AxeViolation, type Checkbox, type Form, type Image, type Link, type Request, type ServedCode, type Snapshot, type Style, type OfferText, type Subresource, type Timer, type Video } from "./sdk.ts";

interface RawLink {
  href: string | null;
  text: string;
  extra: string;
  area: Area;
  button: boolean;
  style?: Style;
  hidden?: true;
}

interface RawForm {
  action: string;
  fields: string[];
  personal: boolean;
  links: RawLink[];
  text: string;
}

interface Dom {
  title: string;
  lang: string;
  alternates: Record<string, string>;
  meta: Record<string, string>;
  text: string;
  links: RawLink[];
  forms: RawForm[];
  checkboxes: Checkbox[];
  subresources: Subresource[];
  images: Image[];
  videos: Video[];
  struck: string[];
}

// Runs inside the page. Works with JavaScript off too, because Playwright evaluates in its own world.
// Everything it needs must be defined inside this function.
function readDom(): Dom {
  // Caps, so a hostile page cannot fill the runner's memory or the report.
  const MAX = { text: 200_000, label: 300, links: 2000, forms: 50, checkboxes: 500, resources: 500, url: 2000, struck: 100 };
  const PERSONAL = /mail|name|phone|tel|address|adresse|street|strasse|zip|plz|birth|geburt/i;
  // querySelectorAll that also looks into open shadow roots, where many consent banners live.
  const all = (root: Document | ShadowRoot, selector: string): Element[] => {
    const found = Array.from(root.querySelectorAll(selector));
    for (const el of Array.from(root.querySelectorAll("*"))) {
      if (el.shadowRoot) found.push(...all(el.shadowRoot, selector));
    }
    return found;
  };
  const BANNER = "dialog,[role=dialog],[role=alertdialog],[aria-modal=true],[id*=cookie i],[class*=cookie i],[id*=consent i],[class*=consent i],[id*=gdpr i],[class*=gdpr i],[id*=cmp i]";
  const areaOf = (el: Element): Area =>
    el.closest(BANNER) || el.getRootNode() instanceof ShadowRoot ? "banner"
    : el.closest("footer,[role=contentinfo]") ? "footer"
    : el.closest("nav,[role=navigation]") ? "nav"
    : el.closest("header,[role=banner]") ? "header"
    : el.closest("main,[role=main]") ? "main"
    : "other";
  // Size and colors as rendered. The background is the first non-transparent one up the tree, through shadow hosts.
  const transparent = (c: string) => c === "transparent" || /^rgba\(.*,\s*0\)$/.test(c);
  const styleOf = (el: Element): Style => {
    const box = el.getBoundingClientRect();
    const css = getComputedStyle(el);
    let background = "rgb(255, 255, 255)";
    for (let node: Element | null = el; node; ) {
      const c = getComputedStyle(node).backgroundColor;
      if (!transparent(c)) {
        background = c;
        break;
      }
      const root = node.getRootNode();
      node = node.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
    }
    return { width: Math.round(box.width), height: Math.round(box.height), fontSize: parseFloat(css.fontSize) || 0, color: css.color, background };
  };
  const urlOf = (value: string | null): string => {
    try {
      return value ? new URL(value, document.baseURI).href.slice(0, MAX.url) : "";
    } catch {
      return "";
    }
  };
  // Rendered and operable: not display:none, visibility:hidden or opacity 0 (also through an ancestor), not disabled.
  const usable = (el: Element): boolean => {
    const visible = typeof el.checkVisibility === "function"
      ? el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true, opacityProperty: true, visibilityProperty: true } as CheckVisibilityOptions)
      : el.getClientRects().length > 0;
    return visible && !(el as HTMLButtonElement).disabled && el.getAttribute("aria-disabled") !== "true";
  };
  const toRaw = (el: Element): RawLink => {
    const isLink = el instanceof HTMLAnchorElement;
    const text = ((el as HTMLElement).innerText || (el as HTMLInputElement).value || el.textContent || "").trim().slice(0, MAX.label);
    const alts = Array.from(el.querySelectorAll("img[alt]")).map((img) => img.getAttribute("alt"));
    const extra = [el.getAttribute("aria-label"), el.getAttribute("title"), ...alts].filter(Boolean).join(" ").slice(0, MAX.label);
    const area = areaOf(el);
    const raw: RawLink = { href: isLink ? (el as HTMLAnchorElement).href : null, text, extra, area, button: !isLink };
    if (area === "banner") raw.style = styleOf(el);
    if (!usable(el)) raw.hidden = true;
    return raw;
  };
  const LINKS = "a[href], button, [role=button], input[type=submit], input[type=button]";

  const forms = Array.from(document.forms).slice(0, MAX.forms).map((form): RawForm => {
    const fields = Array.from(form.elements)
      .filter((el): el is HTMLInputElement => el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)
      .filter((el) => !["hidden", "submit", "button", "checkbox", "radio"].includes(el.type))
      .map((el) => `${el.type}:${el.name || el.id || el.getAttribute("autocomplete") || ""}`);
    // The form and its direct container; never the whole page.
    const around = form.parentElement && form.parentElement !== document.body ? form.parentElement : form;
    return {
      action: form.action,
      fields,
      personal: fields.some((f) => f.startsWith("email:") || f.startsWith("tel:") || PERSONAL.test(f.split(":")[1])),
      links: Array.from(around.querySelectorAll(LINKS)).slice(0, MAX.links).map(toRaw),
      text: ((around as HTMLElement).innerText ?? "").slice(0, 3000),
    };
  });

  const checkboxes = all(document, "input[type=checkbox]").slice(0, MAX.checkboxes).map((el) => {
    const box = el as HTMLInputElement;
    const label = box.labels?.[0]?.innerText || box.closest("label")?.innerText || box.getAttribute("aria-label") || box.parentElement?.textContent || "";
    return { label: label.trim().slice(0, 200), checked: box.checked, disabled: box.disabled };
  });

  // Struck-through short texts with a digit: old prices next to a reduced one. <del>, <s>, <strike> or CSS line-through.
  const struck: string[] = [];
  for (const el of all(document, "body *")) {
    if (struck.length >= MAX.struck) break;
    // Cheap tests first; innerText and computed style only for short texts with a digit.
    const raw = el.textContent ?? "";
    if (raw.length > 80 || !/\d/.test(raw) || el.childElementCount > 2) continue;
    const tag = el.tagName.toLowerCase();
    if (!["del", "s", "strike"].includes(tag) && !getComputedStyle(el).textDecorationLine.includes("line-through")) continue;
    const text = ((el as HTMLElement).innerText ?? raw).trim();
    if (text) struck.push(text.slice(0, 40));
  }

  // Header equivalents in <meta>. name="referrer" is stored as referrer-policy, like the header.
  const meta: Record<string, string> = {};
  for (const el of all(document, "meta[http-equiv], meta[name=referrer i]")) {
    const name = el.getAttribute("http-equiv")?.toLowerCase() || "referrer-policy";
    const value = el.getAttribute("content") ?? "";
    // Browsers apply every policy in the head together and ignore one in the body.
    if (name === "content-security-policy") {
      if (document.head?.contains(el) && value) meta[name] = meta[name] ? `${meta[name]}, ${value}` : value;
    } else meta[name] ??= value;
  }

  // Language alternates of the page: hreflang in lowercase → absolute URL.
  const alternates: Record<string, string> = {};
  for (const el of all(document, "link[rel~=alternate i][hreflang][href]")) {
    const lang = (el.getAttribute("hreflang") ?? "").trim().toLowerCase();
    const href = urlOf(el.getAttribute("href"));
    if (lang && href) alternates[lang] = href;
  }

  return {
    title: document.title.trim().slice(0, 200),
    lang: document.documentElement.getAttribute("lang") ?? "",
    alternates,
    meta,
    text: (document.body?.innerText ?? "").slice(0, MAX.text),
    links: all(document, LINKS).slice(0, MAX.links).map(toRaw),
    forms,
    checkboxes,
    struck: [...new Set(struck)],
    subresources: all(document, "script[src], link[rel~=stylesheet i][href]").slice(0, MAX.resources).map((el) => ({
      url: urlOf(el.getAttribute(el.tagName === "SCRIPT" ? "src" : "href")),
      type: el.tagName === "SCRIPT" ? "script" as const : "stylesheet" as const,
      integrity: !!el.getAttribute("integrity")?.trim(),
    })),
    images: all(document, "img").slice(0, MAX.resources).map((el) => {
      const img = el as HTMLImageElement;
      const box = img.getBoundingClientRect();
      return {
        url: urlOf(img.currentSrc || img.getAttribute("src")),
        loading: (img.getAttribute("loading") ?? "").toLowerCase(),
        belowFold: box.top + window.scrollY >= window.innerHeight,
        width: Math.round(box.width),
        height: Math.round(box.height),
      };
    }),
    videos: all(document, "video").slice(0, MAX.resources).map((el) => {
      const video = el as HTMLVideoElement;
      return {
        url: urlOf(video.currentSrc || video.getAttribute("src") || video.querySelector("source")?.getAttribute("src") || null),
        autoplay: video.hasAttribute("autoplay"),
        muted: video.hasAttribute("muted") || video.muted,
        controls: video.hasAttribute("controls"),
        loop: video.hasAttribute("loop"),
      };
    }),
  };
}

function toLink(raw: RawLink): Link {
  let path = "";
  if (raw.href) {
    try {
      path = decodeURIComponent(new URL(raw.href).pathname).replace(/[-_/.]+/g, " ");
    } catch {
      // keep empty path for unusual hrefs
    }
  }
  return {
    href: raw.href && /^(https?|mailto):/.test(raw.href) ? raw.href : null,
    text: raw.text,
    label: normalize(`${raw.text} ${raw.extra} ${path}`),
    area: raw.area,
    button: raw.button,
    ...(raw.style && { style: raw.style }),
    ...(raw.hidden && { hidden: true as const }),
  };
}

const toForm = (raw: RawForm): Form => ({ ...raw, links: raw.links.map(toLink) });

// ---------- axe-core

const A11Y = loadYaml<{ rules: Record<string, string[]>; custom?: Record<string, string> }>("data/accessibility.yml");
const AXE_RULES = [...new Set(Object.values(A11Y.rules).flat())];
/** Own rules (data/accessibility.yml `custom`): every element matching the selector fails, hidden ones included. */
const AXE_CUSTOM = Object.entries(A11Y.custom ?? {}).filter(([id]) => AXE_RULES.includes(id));
const axeConfigure = () =>
  AXE_CUSTOM.length
    ? `axe.configure({ checks: ${JSON.stringify(AXE_CUSTOM.map(([id]) => id))}.map((id) => ({ id, evaluate: () => false })),
        rules: ${JSON.stringify(AXE_CUSTOM.map(([id, selector]) => ({ id, selector, excludeHidden: false, any: [id], tags: ["rechtzeitig"], metadata: { description: id, help: id } })))} });`
    : "";
const AXE = threshold<{ timeout_ms: number; max_targets: number }>("axe");
/** Elements kept per rule while the light and the dark run are compared; the snapshot keeps `axe.max_targets`. */
const MAX_COMPARED = 500;
/**
 * Runs in the page: axe-core reads "Datenschutz&shy;erklärung" and the lines of a linked card as other words than the
 * name next to them. True when name and visible text are the same but for spaces and soft hyphens, so it is no mismatch.
 */
const sameName = (el: HTMLElement): boolean => {
  const words = (s: string) =>
    s.normalize("NFKC").toLowerCase().replace(/[\u00ad\u200b-\u200d\u2060\ufeff]/g, "").split(/\s+/).map((w) => w.replace(/[^\p{L}\p{N}]/gu, "")).filter(Boolean);
  const ids = (el.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean);
  const root = el.getRootNode() as Document | ShadowRoot;
  const name = ids.map((id) => root.getElementById(id)?.textContent ?? "").join(" ") || (el.getAttribute("aria-label") ?? "");
  const text = words(el.innerText ?? "").join("");
  // Whole words of the name in a row: "DE" is not in "Deutsch".
  const said = words(name);
  return !!text && said.some((_, from) => {
    let joined = "";
    for (let i = from; i < said.length && joined.length < text.length; i++) joined += said[i];
    return joined === text;
  });
};
let axeSource: string | undefined;
// axe-core's own build, unchanged, with its license header. Read once, on the first page that needs it.
const axeScript = () => (axeSource ??= readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8"));

/**
 * Runs the selected axe-core rules in the page and returns their violations, or `axeError` when axe
 * failed ("timeout" when it ran out of time, else the error). page.evaluate is not bound by the page's CSP and loads nothing from the
 * network. The page can tamper with what axe returns, so every value is checked and capped here.
 */
async function runAxe(page: PlaywrightPage, ms: number, rules = AXE_RULES, maxTargets = MAX_COMPARED): Promise<Pick<Snapshot, "axe" | "axeError">> {
  const options = {
    runOnly: { type: "rule", values: rules },
    resultTypes: ["violations"],
    iframes: false,
    elementRef: true, // read by sameName in the page, never returned
    ancestry: false,
    xpath: false,
    performanceTimer: false,
  };
  const script = `(async () => {\n${axeScript()}\n;${axeConfigure()}const r = await axe.run(document, ${JSON.stringify(options)});
    const sameName = ${sameName.toString()};
    for (const v of r.violations) if (v.id === "label-content-name-mismatch") v.nodes = v.nodes.filter((n) => !sameName(n.element));
    return r.violations.filter((v) => v.nodes.length).map((v) => ({ rule: v.id, count: v.nodes.length, targets: v.nodes.slice(0, ${maxTargets}).map((n) => n.target.join(" ")) }));
  })()`;
  const [deadline, stop] = timeoutAfter(ms, "timeout");
  try {
    const raw: unknown = await Promise.race([page.evaluate(script), deadline]);
    if (!Array.isArray(raw)) return { axeError: "no result" };
    const axe = raw
      .filter((v) => v && AXE_RULES.includes(v.rule) && Number.isFinite(v.count) && Array.isArray(v.targets))
      .slice(0, AXE_RULES.length)
      .map((v) => ({
        rule: String(v.rule),
        count: Math.max(0, Math.round(v.count)),
        targets: v.targets.slice(0, maxTargets).map((t: unknown) => String(t).slice(0, 300)),
      }));
    return { axe };
  } catch (e) {
    return { axeError: errorMessage(e).slice(0, 200) };
  } finally {
    stop();
  }
}

const CONTRAST = A11Y.rules["accessibility/contrast"];
const REFLOW = threshold<{ width: number; height: number; tolerance_px: number; wait_ms: number }>("accessibility/reflow");

/** Lets the page react to a new color scheme or window size, and ends its transitions, so colors and sizes are final. */
const settle = async () => {
  const frame = () => new Promise((done) => setTimeout(done, 50));
  await frame();
  for (const a of document.getAnimations()) if (a instanceof CSSTransition) a.finish();
  await frame();
};
/** Runs in the page: the colors of its elements, also in open shadow roots, to see what the dark color scheme changes. */
const readColors = () => {
  const found = new Map<Element, string>();
  const read = (root: Document | ShadowRoot) => {
    for (const el of root.querySelectorAll("*")) {
      if (found.size >= 5000) return;
      const css = getComputedStyle(el);
      found.set(el, `${css.color}${css.backgroundColor}`);
      if (el.shadowRoot) read(el.shadowRoot);
    }
  };
  read(document);
  return found;
};
/** Runs in the page: keeps the elements of `colors` whose color now differs (`same` false) or is as read (`same` true). */
const keepColors = ([colors, same]: [Map<Element, string>, boolean]) => {
  for (const [el, before] of colors) {
    const css = getComputedStyle(el);
    if ((`${css.color}${css.backgroundColor}` === before) !== same) colors.delete(el);
  }
  return colors.size;
};
/** Runs in the page: axe-core takes a page without a background for white, but the browser paints `Canvas`, dark with color-scheme. */
const paintCanvas = () => {
  const transparent = (el: Element | null) => !el || /^rgba\(.*,\s*0\)$|^transparent$/.test(getComputedStyle(el).backgroundColor);
  if (transparent(document.documentElement) && transparent(document.body)) document.documentElement.style.setProperty("background-color", "Canvas", "important");
};

/**
 * Tests the contrast again in the dark color scheme when the page has one: when colors change with it and change back
 * without it, so a page that changes by itself does not count. An element that already failed in the light one is not
 * repeated. `light` holds up to MAX_COMPARED targets per rule.
 */
async function runAxeDark(page: PlaywrightPage, ms: number, light: AxeViolation[]): Promise<Pick<Snapshot, "axe" | "axeDarkError">> {
  const known = new Set(light.filter((v) => CONTRAST.includes(v.rule)).flatMap((v) => v.targets));
  const test = async (): Promise<Pick<Snapshot, "axe" | "axeDarkError">> => {
    const scheme = async (colorScheme: "light" | "dark") => {
      await page.emulateMedia({ colorScheme });
      await page.evaluate(settle);
    };
    const colors = await page.evaluateHandle(readColors);
    await scheme("dark");
    if (!(await page.evaluate(keepColors, [colors, false] as [typeof colors, boolean]))) return { axe: light };
    await page.evaluate(paintCanvas);
    const { axe, axeError } = await runAxe(page, ms, CONTRAST);
    if (!axe) return { axe: light, axeDarkError: axeError };
    const dark = axe.map((v) => {
      const targets = v.targets.filter((t) => !known.has(t));
      return { rule: v.rule, count: v.count - (v.targets.length - targets.length), targets, dark: true };
    }).filter((v) => v.count > 0);
    if (!dark.length) return { axe: light };
    await scheme("light");
    return { axe: (await page.evaluate(keepColors, [colors, true] as [typeof colors, boolean])) ? [...light, ...dark] : light };
  };
  const [deadline, stop] = timeoutAfter(ms, "timeout");
  try {
    return await Promise.race([test(), deadline]);
  } catch (e) {
    return { axe: light, axeDarkError: errorMessage(e).slice(0, 200) };
  } finally {
    stop();
  }
}

/**
 * Runs in the page, in a window of `width`: how far it scrolls sideways (to the left on right-to-left pages), and the
 * innermost elements that reach beyond the window, also in open shadow roots. Tables, images, media and preformatted
 * code may (WCAG 1.4.10 excepts content that needs two dimensions); when nothing else does, the overflow is 0.
 * A page whose root clips the overflow does not scroll.
 */
function readReflow({ width, tolerance, max }: { width: number; tolerance: number; max: number }): { overflow: number; targets: string[] } {
  const none = { overflow: 0, targets: [] };
  const clips = (el: Element | null) => !!el && ["hidden", "clip"].includes(getComputedStyle(el).overflowX);
  if (!document.body || clips(document.documentElement) || clips(document.body)) return none;
  const scrolled = (left: number) => {
    window.scrollTo({ left, behavior: "instant" });
    return Math.round(Math.abs(window.scrollX));
  };
  const right = scrolled(100_000);
  const left = scrolled(-100_000);
  scrolled(0);
  const overflow = Math.max(right, left);
  if (overflow <= tolerance) return none;
  // The parent as rendered: through slots and shadow hosts.
  const up = (el: Element): Element | null => {
    const root = el.getRootNode();
    return el.assignedSlot ?? el.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
  };
  const all: Element[] = [];
  const collect = (root: Element | ShadowRoot) => {
    for (const el of root.querySelectorAll("*")) {
      if (all.length >= 20_000) return;
      all.push(el);
      if (el.shadowRoot) collect(el.shadowRoot);
    }
  };
  collect(document.body);
  const TWO_DIMENSIONS = "table, pre, img, picture, svg, canvas, video, iframe, object, embed, math";
  const twoDimensions = (el: Element) => {
    for (let p: Element | null = el; p; p = up(p)) if (p.matches(TWO_DIMENSIONS)) return true;
    return false;
  };
  // Cut off or scrolled inside a box of its own: does not widen the page.
  const boxed = (el: Element) => {
    for (let p = up(el); p && p !== document.body; p = up(p)) if (getComputedStyle(p).overflowX !== "visible") return true;
    return false;
  };
  const wide = all.filter((el) => {
    const box = el.getBoundingClientRect();
    if (!box.width && !box.height) return false;
    const css = getComputedStyle(el);
    const size = Math.max(box.width, css.overflowX === "visible" ? el.scrollWidth : 0);
    const beyond = right > left ? box.left + size > width + tolerance : box.right - size < -tolerance;
    return beyond && css.position !== "fixed" && !boxed(el);
  });
  const outer = new Set<Element | null>(wide.map(up));
  const inner = wide.filter((el) => !outer.has(el));
  const text = inner.filter((el) => !twoDimensions(el));
  if (inner.length && !text.length) return none;
  const name = (el: Element) => (el.id ? `#${CSS.escape(el.id)}` : [el.localName, ...Array.from(el.classList).slice(0, 2).map((c) => CSS.escape(c))].join("."));
  const selector = (el: Element) => {
    const path = [name(el)];
    for (let p = up(el); p && p !== document.body && path.length < 3 && !path[0].startsWith("#"); p = up(p)) path.unshift(name(p));
    return path.join(" > ");
  };
  return { overflow, targets: [...new Set(text.map(selector))].slice(0, max) };
}

/** Loads nothing again: narrows the window of the open page, so it must run after everything else was read. */
async function runReflow(page: PlaywrightPage, ms: number): Promise<Pick<Snapshot, "reflow" | "reflowError">> {
  const [deadline, stop] = timeoutAfter(ms, "timeout");
  const test = async () => {
    await page.setViewportSize({ width: REFLOW.width, height: REFLOW.height });
    await page.evaluate(settle);
    const read = () => page.evaluate(readReflow, { width: REFLOW.width, tolerance: REFLOW.tolerance_px, max: AXE.max_targets });
    if (!(await read()).overflow) return { overflow: 0, targets: [] };
    // Scripts often react to a new size only after a pause, so what is too wide is measured once more.
    await new Promise((done) => setTimeout(done, REFLOW.wait_ms));
    return read();
  };
  try {
    const raw = await Promise.race([test(), deadline]);
    if (!raw || !Number.isFinite(raw.overflow) || !Array.isArray(raw.targets)) return { reflowError: "no result" };
    return { reflow: { overflow: raw.overflow, targets: raw.targets.slice(0, AXE.max_targets).map((t) => String(t).slice(0, 300)) } };
  } catch (e) {
    return { reflowError: errorMessage(e).slice(0, 200) };
  } finally {
    stop();
  }
}

/**
 * Runs in the page before its own scripts, in the load with JavaScript only (`page.addInitScript`). Records what the
 * page does on its own while nobody clicks: every distinct document title (dfa/fake-notification) and calls of
 * the permission prompts for notifications and push (dfa/push-on-load) with the first script URL on the stack.
 * Read back with `window.__rechtzeitig()`. Everything it needs must be defined inside this function.
 */
function watchPage(): void {
  const MAX = 20;
  const titles: string[] = [];
  const prompts: Array<{ api: string; script: string }> = [];
  const title = () => {
    const t = (document.title ?? "").trim().slice(0, 200);
    if (t && titles[titles.length - 1] !== t && titles.length < MAX) titles.push(t);
  };
  setInterval(title, 250);
  document.addEventListener("DOMContentLoaded", title);
  const caller = () => /https?:\/\/[^\s)]+?(?=:\d+:\d+)/.exec(new Error().stack ?? "")?.[0] ?? "";
  const wrap = (owner: object | undefined, name: string, api: string) => {
    const original = owner && (owner as Record<string, unknown>)[name];
    if (typeof original !== "function") return;
    (owner as Record<string, unknown>)[name] = function (this: unknown, ...args: unknown[]) {
      if (prompts.length < MAX) prompts.push({ api, script: caller().slice(0, 2000) });
      return original.apply(this, args);
    };
  };
  wrap(typeof Notification === "function" ? Notification : undefined, "requestPermission", "Notification.requestPermission");
  wrap(typeof PushManager === "function" ? PushManager.prototype : undefined, "subscribe", "PushManager.subscribe");
  Object.defineProperty(window, "__rechtzeitig", { value: () => (title(), { titles: titles.slice(), prompts: prompts.slice() }) });
}

/** What watchPage recorded; values from the page are checked and capped, the page can change them. */
async function watched(page: PlaywrightPage): Promise<Pick<Snapshot, "titles" | "prompts">> {
  const raw: unknown = await page.evaluate(() => (window as unknown as { __rechtzeitig?: () => unknown }).__rechtzeitig?.()).catch(() => undefined);
  const r = (raw ?? {}) as { titles?: unknown; prompts?: unknown };
  const list = (v: unknown) => (Array.isArray(v) ? v.slice(0, 20) : []);
  return {
    titles: list(r.titles).map((t) => String(t).slice(0, 200)),
    prompts: list(r.prompts)
      .filter((p) => p && typeof p.api === "string")
      .map((p) => ({ api: String(p.api).slice(0, 50), script: isWebUrl(String(p.script ?? "")) ? String(p.script).slice(0, 2000) : "" })),
  };
}

// ---------- countdowns (dfa/fake-countdown)

const COUNTDOWN = loadYaml<{ countdown: string[] }>("data/dark-patterns.yml").countdown;
const TIMERS = threshold<{ wait_ms: number }>("dfa/fake-countdown");

/**
 * Runs inside the page: the innermost elements whose short text looks like a countdown, read once, then again after
 * `wait` ms. Waits only when there is one. Everything it needs must be defined inside this function.
 */
async function readTimers({ patterns, wait }: { patterns: string[]; wait: number }): Promise<Array<{ text: string; later: string }>> {
  const MAX = 20;
  const res = patterns.map((p) => new RegExp(p, "u"));
  const textOf = (el: Element) => ((el as HTMLElement).innerText ?? el.textContent ?? "").replace(/\s+/g, " ").trim();
  const found: Element[] = [];
  const walk = (root: Document | ShadowRoot) => {
    for (const el of Array.from(root.querySelectorAll(root instanceof Document ? "body *" : "*"))) {
      if (el.shadowRoot) walk(el.shadowRoot);
      const raw = el.textContent ?? "";
      if (raw.length > 200 || !/\d/.test(raw)) continue;
      const text = textOf(el);
      if (text.length <= 80 && res.some((re) => re.test(text))) found.push(el);
    }
  };
  walk(document);
  // The innermost one: a container around a countdown has the same text.
  const timers = found.filter((el) => !found.some((other) => other !== el && el.contains(other))).slice(0, MAX);
  if (!timers.length) return [];
  const first = timers.map(textOf);
  await new Promise((done) => setTimeout(done, wait));
  return timers.map((el, i) => ({ text: first[i].slice(0, 80), later: textOf(el).slice(0, 80) }));
}

/** Countdown-like texts of the page, sampled twice; values from the page are checked and capped. */
async function timers(page: PlaywrightPage): Promise<Timer[]> {
  const at = Date.now();
  const raw: unknown = await page.evaluate(readTimers, { patterns: COUNTDOWN, wait: TIMERS.wait_ms }).catch(() => []);
  return (Array.isArray(raw) ? raw.slice(0, 20) : [])
    .filter((t) => t && typeof t.text === "string" && typeof t.later === "string")
    .map((t) => ({ text: String(t.text).slice(0, 80), later: String(t.later).slice(0, 80), at }));
}

// ---------- prices and subscription terms (dfa/renewal-prominence)

/**
 * Runs inside the page: the text blocks (the nearest element that is not inline) of the visible text, each with the
 * font size and color most of its characters have, its largest font size and its background, and the font size most
 * of the page's text has. Everything it needs must be defined inside this function.
 */
function readOffers(): { textSize: number; blocks: OfferText[] } {
  const MAX = { nodes: 5000, blocks: 400, chars: 300 };
  const transparent = (c: string) => c === "transparent" || /^rgba\(.*,\s*0\)$/.test(c);
  const backgroundOf = (el: Element) => {
    for (let node: Element | null = el; node; node = node.parentElement) {
      const c = getComputedStyle(node).backgroundColor;
      if (!transparent(c)) return c;
    }
    return "rgb(255, 255, 255)";
  };
  const most = <T>(counts: Map<T, number>): T | undefined => [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
  const page = new Map<number, number>();
  const blocks = new Map<Element, { looks: Map<string, number>; max: number }>();
  const walker = document.createTreeWalker(document.body ?? document.documentElement, NodeFilter.SHOW_TEXT);
  for (let n = 0, node = walker.nextNode(); node && n < MAX.nodes; node = walker.nextNode(), n++) {
    const chars = (node.textContent ?? "").trim().length;
    const el = node.parentElement;
    if (!chars || !el || !el.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true } as CheckVisibilityOptions)) continue;
    const css = getComputedStyle(el);
    const size = parseFloat(css.fontSize) || 0;
    page.set(size, (page.get(size) ?? 0) + chars);
    let block: Element = el;
    while (block.parentElement && getComputedStyle(block).display.startsWith("inline")) block = block.parentElement;
    if (!blocks.has(block) && blocks.size >= MAX.blocks) continue;
    const entry = blocks.get(block) ?? { looks: new Map(), max: 0 };
    const look = `${size}|${css.color}`;
    entry.looks.set(look, (entry.looks.get(look) ?? 0) + chars);
    entry.max = Math.max(entry.max, size);
    blocks.set(block, entry);
  }
  const out: OfferText[] = [];
  for (const [el, { looks, max }] of blocks) {
    const text = ((el as HTMLElement).innerText ?? "").replace(/\s+/g, " ").trim();
    if (!text || text.length > MAX.chars) continue;
    const [size, color] = (most(looks) ?? "0|").split("|");
    out.push({ text, fontSize: Number(size), maxFontSize: max, color, background: backgroundOf(el) });
  }
  return { textSize: most(page) ?? 0, blocks: out };
}

const PRICE = loadYaml<{ price: string[] }>("data/shop.yml").price.map((p) => new RegExp(p, "i"));
let offerWords: RegExp[] | undefined;
/** Prices and the phrases of every language in lang/, read once: capture runs before the scan languages are known. */
const isOffer = (text: string) => {
  offerWords ??= (() => {
    const all = loadLanguages(availableLanguages()).text;
    return [...PRICE, ...["price_period", "auto_renewal", "free_trial"].flatMap((c) => all[c] ?? [])];
  })();
  const t = normalize(text);
  return offerWords.some((re) => re.test(t));
};

/** The text blocks of readOffers with a price or a subscription term; values from the page are checked and capped. */
async function offers(page: PlaywrightPage): Promise<Snapshot["offers"]> {
  const raw = (await page.evaluate(readOffers).catch(() => undefined)) as { textSize?: unknown; blocks?: unknown } | undefined;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const blocks = (Array.isArray(raw?.blocks) ? raw.blocks : [])
    .filter((b) => b && typeof b.text === "string" && isOffer(b.text))
    .slice(0, 30)
    .map((b) => ({ text: String(b.text).slice(0, 300), fontSize: num(b.fontSize), maxFontSize: num(b.maxFontSize), color: String(b.color).slice(0, 60), background: String(b.background).slice(0, 60) }));
  return { textSize: num(raw?.textSize), blocks };
}

const IDLE = 5000;
const MAX_REQUESTS = 5000;

/** A load that got nothing: status 0, no content. */
export const emptySnapshot = (finalUrl: string): Snapshot => ({
  status: 0, finalUrl, headers: {}, meta: {}, lang: "", alternates: {}, titles: [], prompts: [], timers: [], offers: { textSize: 0, blocks: [] }, text: "", links: [], forms: [], checkboxes: [], struck: [], requests: [], cookies: [], storage: [], subresources: [], images: [], videos: [],
});

const CODE = threshold<{ max_file_chars: number; max_files: number }>("code");

/**
 * Keeps the bodies of documents and scripts across a whole crawl, once per URL, within the limits of
 * data/thresholds.yml `code`, for checks that read the served code. Bodies never reach the report.
 */
export class CodeCollector {
  readonly files: ServedCode[] = [];
  /** URLs not kept because `max_files` was reached, or because the body is larger than `max_file_chars` can hold. */
  readonly skipped: string[] = [];
  private seen = new Set<string>();
  /** Slots taken by bodies still being read, so concurrent responses cannot pass `max_files`. */
  private reserved = 0;

  private readonly maxChars: number;

  constructor(maxChars = CODE.max_file_chars) {
    this.maxChars = maxChars;
  }

  async take(res: PlaywrightResponse, type: ServedCode["type"], bytesOf?: (url: string) => number | undefined | Promise<number | undefined>): Promise<void> {
    const url = res.url();
    if (!isWebUrl(url) || this.seen.has(url) || res.status() < 200 || res.status() >= 300) return;
    this.seen.add(url);
    if (this.files.length + this.reserved >= CODE.max_files) {
      this.skipped.push(url);
      return;
    }
    this.reserved++; // taken before the awaits, released after them
    // Wait until the body has fully arrived, then count its bytes: a chunked response has no Content-Length announcing the size.
    const announced = Number(res.headers()["content-length"]);
    const counted = bytesOf ? await bytesOf(url) : undefined;
    const bytes = counted ?? (Number.isFinite(announced) ? announced : undefined);
    // A UTF-8 character has at most 4 bytes: a body larger than that cannot fit max_file_chars, so it is not read.
    if (bytes !== undefined && bytes > this.maxChars * 4) {
      this.reserved--;
      this.skipped.push(url);
      return;
    }
    const body = await res.text().catch(() => undefined);
    this.reserved--;
    if (body === undefined) return;
    this.files.push({ url, type, body: body.slice(0, this.maxChars), truncated: body.length > this.maxChars });
  }
}

/**
 * Loads a URL once in the given browser context and records what a visitor gets without clicking anything.
 * With `code`, the bodies of documents and scripts go there. `idle` is the longest wait for the network to settle
 * after load; tests shorten it to reach the deadline sooner.
 */
export async function capture(context: BrowserContext, url: string, js: boolean, timeout: number, code?: CodeCollector, idle = IDLE): Promise<Snapshot> {
  const page = await context.newPage();
  const bodies: Promise<void>[] = [];
  // With the cache off, every page answers with its own headers, and checks see each file as a first visit would.
  // The CDP session also counts the bytes as they arrive, so a body without Content-Length is bounded as well.
  const received = new Map<string, number>();
  const bodyDone = new Map<string, Promise<void>>();
  const bodyResolve = new Map<string, () => void>();
  const cdp = await context.newCDPSession(page).catch(() => undefined);
  if (cdp) {
    const byRequest = new Map<string, string>();
    await cdp.send("Network.enable").catch(() => {});
    await cdp.send("Network.setCacheDisabled", { cacheDisabled: true }).catch(() => {});
    cdp.on("Network.responseReceived", (e) => {
      if (isWebUrl(e.response.url)) byRequest.set(e.requestId, e.response.url);
    });
    cdp.on("Network.dataReceived", (e) => {
      const url = byRequest.get(e.requestId);
      if (url) received.set(url, (received.get(url) ?? 0) + e.dataLength);
    });
    const finish = (requestId: string) => {
      const url = byRequest.get(requestId);
      if (url) bodyResolve.get(url)?.();
    };
    cdp.on("Network.loadingFinished", (e) => finish(e.requestId));
    cdp.on("Network.loadingFailed", (e) => finish(e.requestId));
  }
  const bytesOf = async (url: string): Promise<number | undefined> => {
    await bodyDone.get(url);
    return received.get(url);
  };
  const requests: Snapshot["requests"] = [];
  const pending = new Map<PlaywrightRequest, Request>();
  let recording = true;
  page.on("request", (r) => {
    const u = r.url();
    if (!recording || !isWebUrl(u) || requests.length >= MAX_REQUESTS) return;
    // The body's byte count is awaited per URL, so the promise exists from the request on (the response event may come first).
    if (!bodyDone.has(u)) bodyDone.set(u, new Promise<void>((done) => bodyResolve.set(u, done)));
    const entry: Request = { url: u, host: new URL(u).hostname, type: r.resourceType() };
    requests.push(entry);
    pending.set(r, entry);
  });
  page.on("response", (res) => {
    const entry = pending.get(res.request());
    if (!entry) return;
    pending.delete(res.request());
    const h = res.headers();
    entry.status = res.status();
    if (h["content-type"]) entry.contentType = h["content-type"];
    if (h["cache-control"]) entry.cacheControl = h["cache-control"];
    if (h["expires"]) entry.expires = h["expires"];
    if (h["content-encoding"]) entry.contentEncoding = h["content-encoding"].toLowerCase();
    const length = Number(h["content-length"]);
    if (h["content-length"] && Number.isFinite(length)) entry.contentLength = length;
    if (code && (entry.type === "script" || entry.type === "document")) bodies.push(code.take(res, entry.type, bytesOf));
  });
  const before = new Set((await context.cookies()).map(cookieKey));
  if (js) await page.addInitScript(watchPage);
  const load = async (): Promise<Snapshot> => {
    const response = await page.goto(url, { waitUntil: "load", timeout });
    if (js) await page.waitForLoadState("networkidle", { timeout: idle }).catch(() => {});
    const dom = await page.evaluate(readDom);
    const seen = js ? await watched(page) : { titles: [], prompts: [] };
    const timed = js ? await timers(page) : [];
    const priced = js ? await offers(page) : { textSize: 0, blocks: [] };
    const axe = js ? await runAxe(page, Math.min(AXE.timeout_ms, timeout)) : {};
    const storage = js
      ? await page.evaluate(() => {
          try {
            return Object.keys(localStorage);
          } catch {
            return [];
          }
        })
      : [];
    // Only cookies this load added; the context keeps cookies from earlier pages.
    const cookies = (await context.cookies())
      .filter((c) => !before.has(cookieKey(c)))
      .map((c) => ({ name: c.name, domain: c.domain.replace(/^\./, ""), secure: c.secure, httpOnly: c.httpOnly, sameSite: c.sameSite, expires: c.expires }));
    // Last, since both change the page: the dark color scheme, then the narrow window. What the page loads or where it
    // goes from here on is not what a visitor gets, so nothing more is recorded.
    recording = false;
    const finalUrl = page.url();
    const late = js && axe.axe ? await runAxeDark(page, Math.min(AXE.timeout_ms, timeout), axe.axe) : {};
    const axeAll = late.axe ?? axe.axe;
    const narrow = js ? await runReflow(page, Math.min(AXE.timeout_ms, timeout)) : {};
    // Bodies are read while the page is open; take() never throws.
    await Promise.all(bodies);
    return {
      status: response?.status() ?? 0,
      finalUrl,
      headers: response?.headers() ?? {},
      meta: dom.meta,
      lang: dom.lang,
      alternates: dom.alternates,
      titles: [...new Set([...seen.titles, ...(dom.title ? [dom.title] : [])])],
      prompts: seen.prompts,
      timers: timed,
      offers: priced,
      text: dom.text,
      links: dom.links.map(toLink),
      forms: dom.forms.map(toForm),
      checkboxes: dom.checkboxes,
      struck: dom.struck,
      requests,
      cookies,
      storage,
      subresources: dom.subresources,
      images: dom.images,
      videos: dom.videos,
      ...axe,
      ...late,
      ...(axeAll && { axe: axeAll.map((v) => ({ ...v, targets: v.targets.slice(0, AXE.max_targets) })) }),
      ...narrow,
    };
  };
  // page.evaluate has no timeout: a page that never yields (while (true) {}) would block the scan forever.
  const [deadline, stop] = timeoutAfter(2 * timeout + idle + (js ? 3 * Math.min(AXE.timeout_ms, timeout) + TIMERS.wait_ms : 0), "page did not finish loading in time");
  try {
    return await Promise.race([load(), deadline]);
  } catch (e) {
    return { ...emptySnapshot(url), error: errorMessage(e), requests: [...requests] };
  } finally {
    stop();
    await page.close().catch(() => {});
  }
}
