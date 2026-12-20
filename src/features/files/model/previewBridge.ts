// Keep this as ES2017 source. Bundler helpers from the app don't exist in the frame.
// Clicks are read last, on the window, so a page that handles its own link wins.
const bridge = String.raw`<script>try { (function (w, d) {
  function safe(fn) {
    return function (event) {
      try {
        fn(event);
      } catch (_) {}
    };
  }
  safe(function () { d.currentScript.remove(); })();

  function memoryStorage() {
    const items = new Map();
    const methods = {
      getItem(key) {
        key = String(key);
        return items.has(key) ? items.get(key) : null;
      },
      setItem(key, value) { items.set(String(key), String(value)); },
      removeItem(key) { items.delete(String(key)); },
      clear() { items.clear(); },
      key(n) { return (n >>> 0) < items.size ? Array.from(items.keys())[n >>> 0] : null; },
      get length() { return items.size; }
    };
    return new Proxy(Object.create(null), {
      get(_, k) {
        if (Object.prototype.hasOwnProperty.call(methods, k)) {
          return methods[k];
        }
        return items.has(k) ? items.get(k) : Object.prototype[k];
      },
      set(_, k, v) { methods.setItem(k, v); return true; },
      deleteProperty(_, k) { items.delete(k); return true; },
      has(_, k) { return items.has(k) || Object.prototype.hasOwnProperty.call(methods, k); },
      ownKeys() { return Array.from(items.keys()); },
      getOwnPropertyDescriptor(_, k) {
        if (items.has(k)) {
          return { configurable: true, enumerable: true, writable: true, value: items.get(k) };
        }
      }
    });
  }
  ["localStorage", "sessionStorage"].forEach(safe(function (name) {
    try {
      void w[name];
    } catch (_) {
      Object.defineProperty(w, name, { configurable: true, value: memoryStorage() });
    }
  }));
  safe(function () {
    try {
      void d.cookie;
    } catch (_) {
      Object.defineProperty(d, "cookie", { configurable: true, get() { return ""; }, set() {} });
    }
  })();

  let remaining = 50;
  const seen = new Set();
  function post(message) {
    try {
      w.parent.postMessage(message, "*");
    } catch (_) {}
  }
  function problem(kind, url, detail) {
    if (!remaining) {
      return;
    }
    url = String(url || "").slice(0, 300);
    detail = String(detail || "").slice(0, 300);
    const asset = kind === "resource" || (kind === "csp" && detail !== "connect-src");
    const key = asset ? "file:" + url : kind + ":" + url + ":" + detail;
    if (!seen.has(key)) {
      seen.add(key);
      remaining--;
      post({ type: "monocode:preview-problem", kind, url, detail });
    }
  }
  ["alert", "confirm", "prompt"].forEach(safe(function (name) {
    const report = safe(function () { problem("dialog", "", name); });
    w[name] = function () {
      report();
      return name === "confirm" ? false : name === "prompt" ? null : undefined;
    };
  }));
  function scriptError(message, line, url) {
    problem("script", url, (line ? "Line " + line + " — " : "") + message);
  }
  d.addEventListener("securitypolicyviolation", safe(function (e) {
    problem("csp", e.blockedURI, e.effectiveDirective);
  }), true);
  w.addEventListener("error", safe(function (e) {
    const el = e.target;
    if (el && /^(img|script|link|video|audio|source)$/i.test(el.tagName)) {
      problem("resource", el.currentSrc || el.src || el.href, el.tagName);
    } else if (e.message) {
      scriptError(e.message, e.lineno, e.filename);
    }
  }), true);
  w.addEventListener("unhandledrejection", safe(function (e) {
    const reason = e.reason || {};
    const line = /:(\d+):\d+\)?(?:\n|$)/.exec(reason.stack || "");
    scriptError(reason.message || String(e.reason), reason.lineNumber || reason.line || (line && line[1]), reason.fileName);
  }));

  w.addEventListener("click", safe(function (e) {
    const link = e.target.closest("a[href],area[href]");
    if (!link || e.defaultPrevented) {
      return;
    }
    e.preventDefault();
    if (!e.isTrusted) {
      return;
    }
    const url = new URL(link.getAttribute("href"), d.baseURI);
    const page = new URL(w.location.href);
    if (url.href.split("#")[0] === page.href.split("#")[0]) {
      if (url.href.includes("#")) {
        w.location.hash = url.hash || "#";
      }
      return;
    }
    if (url.href.length > 300) {
      return;
    }
    if (url.protocol === page.protocol && url.host === page.host) {
      const prefix = /^\/file-preview\/[^/]+\//.exec(page.pathname);
      if (prefix && url.pathname.startsWith(prefix[0]) && /\.html?$/i.test(decodeURIComponent(url.pathname))) {
        post({ type: "monocode:preview-open-page", url: url.href });
      }
    } else if (/^https?:$/.test(url.protocol)) {
      post({ type: "monocode:open-link", url: url.href });
    }
  }));

  function checkBlank() {
    const width = w.innerWidth, height = w.innerHeight;
    if (!width || !height) {
      return;
    }
    function inView(box) {
      return box.width > 0 && box.height > 0 && box.bottom > 0 && box.right > 0 &&
        box.top < height && box.left < width;
    }
    function paints(style, box) {
      /* A coat of paint over the whole page is a backdrop, not content. */
      return !/^(transparent|rgba\(.*, 0\))$/.test(style.backgroundColor || "transparent") &&
        (box.width < width * 0.9 || box.height < height * 0.9);
    }
    const opacity = new WeakMap();
    const unseen = new WeakSet();
    const range = d.createRange();
    const nodes = d.createTreeWalker(d.documentElement, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let node = nodes.currentNode; node; node = nodes.nextNode()) {
      const parentOpacity = opacity.get(node.parentElement);
      if (node.nodeType === 3) {
        if (parentOpacity > 0.05 && !unseen.has(node.parentElement) && node.data.trim()) {
          range.selectNodeContents(node);
          if (Array.from(range.getClientRects()).some(inView)) {
            return;
          }
        }
        continue;
      }
      const style = w.getComputedStyle(node);
      const hidden = style.display === "none" || style.contentVisibility === "hidden";
      const effective = hidden ? 0 : (parentOpacity === undefined ? 1 : parentOpacity) * Number(style.opacity);
      opacity.set(node, effective);
      if (effective <= 0.05) {
        continue;
      }
      /* A visible child can sit inside a parent with visibility: hidden. */
      if (style.visibility === "hidden" || style.visibility === "collapse") {
        unseen.add(node);
        continue;
      }
      const box = node.getBoundingClientRect();
      /* The page's own background is a backdrop, however short the body is. */
      if (!inView(box) || /^(html|body)$/i.test(node.tagName)) {
        continue;
      }
      if (style.backgroundImage && style.backgroundImage !== "none") {
        return;
      }
      if (box.width >= 8 && box.height >= 8 && (node.shadowRoot || paints(style, box) ||
        /^(img|svg|canvas|video|input|button|select|textarea)$/i.test(node.tagName))) {
        return;
      }
    }
    problem("blank", "", "");
  }
  w.addEventListener("load", safe(function () {
    w.setTimeout(safe(checkBlank), 1500);
  }), { once: true });
})(window, document); } catch (_) {}</script>`.replace(/\n\s*/g, " ");

// Only scan the preamble. A string in a script or a template is not the page's head.
export function withPreviewBridge(source: string): string {
  const token =
    /\s+|<!--[\s\S]*?-->|<(!doctype|html|head)(?=[\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>/iy;
  let offset = 0;
  let match: RegExpExecArray | null;
  while ((match = token.exec(source))) {
    if (match[1]) {
      offset = token.lastIndex;
      if (match[1].toLowerCase() === "head") {
        break;
      }
    }
  }
  return source.slice(0, offset) + bridge + source.slice(offset);
}

export type PreviewProblemMessage = {
  type: "monocode:preview-problem";
  kind: "csp" | "resource" | "script" | "dialog" | "blank";
  url: string;
  detail: string;
};

type PreviewMessage =
  | PreviewProblemMessage
  | { type: "monocode:open-link" | "monocode:preview-open-page"; url: string };

type Page = { urlPath: string; localAssets: boolean };

export type PreviewProblem = {
  key: string;
  what: string;
  why: string;
  missingPath?: string;
};

function singleLine(text: string): string {
  return text.replace(
    /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g,
    "",
  );
}

function parseUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function isPreviewUrl(url: URL): boolean {
  return (
    !url.username &&
    !url.password &&
    ((url.protocol === "monoartifact:" && url.host === "localhost") ||
      (url.protocol === "http:" && url.host === "monoartifact.localhost"))
  );
}

export function parsePreviewMessage(data: unknown): PreviewMessage | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return null;
  }
  const { type, kind, url, detail } = data as Record<string, unknown>;
  if (typeof url !== "string") {
    return null;
  }
  if (type === "monocode:preview-problem") {
    if (
      typeof detail !== "string" ||
      (kind !== "csp" &&
        kind !== "resource" &&
        kind !== "script" &&
        kind !== "dialog" &&
        kind !== "blank")
    ) {
      return null;
    }
    return {
      type,
      kind,
      url: singleLine(url.slice(0, 300)),
      detail: singleLine(detail.slice(0, 300)),
    };
  }
  // Never open a truncated or rewritten destination.
  if (url.length > 300 || singleLine(url) !== url) {
    return null;
  }
  const target = parseUrl(url);
  if (!target) {
    return null;
  }
  if (
    type === "monocode:open-link" &&
    /^https?:\/\//i.test(url) &&
    !isPreviewUrl(target)
  ) {
    return { type, url };
  }
  if (type === "monocode:preview-open-page" && isPreviewUrl(target)) {
    return { type, url };
  }
  return null;
}

function decode(text: string): string | null {
  try {
    return decodeURIComponent(text);
  } catch {
    return null;
  }
}

// Check the original segments before URL normalization can erase traversal.
function localPath(raw: string, page: Page): string | null {
  const prefix = /^\/?(file-preview\/[^/]+\/)/.exec(page.urlPath)?.[1];
  const path =
    /^(?:monoartifact:\/\/localhost|http:\/\/monoartifact\.localhost)\/([^?#]*)/i.exec(
      raw,
    )?.[1];
  if (!prefix || !path?.startsWith(prefix)) {
    return null;
  }
  const parts: string[] = [];
  for (const part of path.slice(prefix.length).split("/")) {
    const value = decode(part);
    if (
      !value ||
      value === "." ||
      value === ".." ||
      /[\\/:]/.test(value) ||
      singleLine(value) !== value
    ) {
      return null;
    }
    parts.push(value);
  }
  return parts.join("/");
}

function hiddenFile(path: string): boolean {
  return /(^|\/)\.git(\/|$)|(^|\/)\.[^/]*$/i.test(path);
}

export function previewPagePath(url: string, page: Page): string | null {
  if (!page.localAssets) {
    return null;
  }
  const path = localPath(url, page);
  return path && /\.html?$/i.test(path) && !hiddenFile(path) ? path : null;
}

// Keep in sync with asset_mime in src-tauri/src/file_preview.rs.
const assetType =
  /\.(css|js|mjs|png|jpg|jpeg|gif|webp|avif|svg|ico|woff2?|ttf|otf|mp4|m4v|webm|mov|mp3|m4a|ogg|wav)$/i;

export function describeProblem(
  message: PreviewProblemMessage,
  page: Page,
): PreviewProblem {
  const { kind, url, detail } = message;
  if (kind === "blank") {
    return {
      key: "blank",
      what: "Blank page",
      why: "Content is often hidden until a script or stylesheet shows it, so make it visible by default.",
    };
  }
  if (kind === "script") {
    // WebKit hides the message and line of an error in an opaque origin.
    if (/^Script error\.?$/.test(detail)) {
      return {
        key: "script",
        what: localPath(url, page) ?? "Script error",
        why: "A script on this page failed and the preview cannot see the message, so check the scripts for syntax errors, undefined names and libraries that did not load.",
      };
    }
    return {
      key: `script:${url}:${detail}`,
      what: localPath(url, page) ?? "Script error",
      why: `Fix the JavaScript error — ${detail || "unknown error"}`,
    };
  }
  if (kind === "dialog") {
    return {
      key: `dialog:${detail}`,
      what: `${detail}()`,
      why: `The preview blocks ${detail} dialogs, so show the message or controls on the page.`,
    };
  }
  const target = parseUrl(url);
  const remote =
    target && !isPreviewUrl(target) && /^(https?|wss?):$/.test(target.protocol);
  const path = localPath(url, page);
  const name = target?.pathname.split("/").pop();
  const what = remote
    ? target.host + (name ? "/" + singleLine(decode(name) ?? name) : "")
    : (path ??
      (target ? singleLine(decode(target.pathname) ?? target.pathname) : url));
  if (kind === "csp" && detail === "connect-src") {
    return {
      key: "connect:" + url,
      what: what || "Network request",
      why: "The preview blocks fetch, XHR and WebSockets, so put the data in the page.",
    };
  }
  if (url === "eval" || url === "wasm-eval") {
    return {
      key: "eval",
      what: "eval",
      why: "The preview blocks dynamic code execution, so use ordinary JavaScript functions.",
    };
  }
  const file = { key: "file:" + url, what: what || "Blocked resource" };
  if (kind === "csp" && detail === "frame-src") {
    return {
      ...file,
      why: "The preview blocks iframes, so include the content directly in the page.",
    };
  }
  if (kind === "csp" && detail === "worker-src") {
    return {
      ...file,
      why: "The preview blocks web workers, so run the script in the page.",
    };
  }
  if (remote) {
    return {
      ...file,
      why: "The preview has no internet access, so embed the file or copy it into the project and use a relative path.",
    };
  }
  if (!path) {
    return {
      ...file,
      why: 'A path starting with "/" or climbing above the session folder cannot load here, so use a relative path inside the project.',
    };
  }
  if (!page.localAssets) {
    return {
      ...file,
      why: "This page is outside the session folder and cannot load nearby files, so move it into the project or embed the file.",
    };
  }
  if (hiddenFile(path)) {
    return {
      ...file,
      why: "The preview excludes dot-files and .git, so use a regular project file.",
    };
  }
  if (!assetType.test(path)) {
    return {
      ...file,
      why: "The preview cannot serve this file type, so put the data in the page or a .js file.",
    };
  }
  return {
    ...file,
    why: "The file may be missing, behind a symlink or over 16 MB, so check the path and use a regular file within the limit.",
    missingPath: path,
  };
}

export function problemsForAgent(
  pagePath: string,
  problems: PreviewProblem[],
): string {
  return [
    "Preview problems in " + singleLine(pagePath),
    ...problems.map(({ what, why }) => `- ${what} — ${why}`),
    "Please fix these so the page works offline as one self-contained file or with relative files inside the project.",
  ].join("\n");
}
