// happy-dom 17 does two things a browser does not:
// - Window.postMessage sets MessageEvent.source to the target's parent, or to the
//   target itself when it has no parent. PostMessageTransport then ignores the view.
// - Assigning iframe.srcdoc destroys the current contentWindow. The host must keep
//   one endpoint that forwards to whatever window is live after that assignment.
// The built HTML is unchanged. The iframe's parent window is not the vitest window,
// so the correction is installed on the prototype that actually owns postMessage.
// Sender tracking follows document.write and script insertion because the view posts
// ui/initialize on a later turn, after currentScript has been cleared.

const PATCHED = Symbol.for("gdl10.postMessageSource");
const HOOKS = Symbol.for("gdl10.postMessageSourceHooks");
const ENDPOINT = Symbol.for("gdl10.frameEndpoint");

type StampedFrame = HTMLIFrameElement & { [ENDPOINT]?: Window };
type WritableProto = Record<string | symbol, unknown>;

let lastSender: Window | undefined;
let senderStamp = 0;
let consumedStamp = 0;

function noteDocument(doc: Document | null | undefined): void {
  const view = doc?.defaultView;
  if (!view || view.closed) return;
  lastSender = view;
  senderStamp += 1;
}

function isScript(node: Node): boolean {
  return node.nodeType === 1 && (node as Element).tagName === "SCRIPT";
}

function prototypeOwning(start: object, key: string): WritableProto | null {
  let proto = Object.getPrototypeOf(start) as WritableProto | null;
  while (proto) {
    if (Object.prototype.hasOwnProperty.call(proto, key)) return proto;
    proto = Object.getPrototypeOf(proto) as WritableProto | null;
  }
  return null;
}

function patchMethod(proto: WritableProto, key: string, wrap: (original: (...args: never[]) => unknown) => (...args: never[]) => unknown): void {
  const mark = Symbol.for(`gdl10.${key}`);
  if (proto[mark]) return;
  proto[mark] = true;
  const original = proto[key] as (...args: never[]) => unknown;
  proto[key] = wrap(original);
}

function installDocumentHooks(doc: Document | null | undefined): void {
  if (!doc) return;
  const docProto = prototypeOwning(doc, "write");
  if (docProto) {
    patchMethod(docProto, "write", (original) => function (this: Document, ...text: string[]) {
      noteDocument(this);
      return original.apply(this, text as never[]);
    });
    if (typeof docProto.writeln === "function") {
      patchMethod(docProto, "writeln", (original) => function (this: Document, ...text: string[]) {
        noteDocument(this);
        return original.apply(this, text as never[]);
      });
    }
  }
  const nodeProto = prototypeOwning(doc, "appendChild") ?? prototypeOwning(doc.body ?? doc, "appendChild");
  if (!nodeProto) return;
  patchMethod(nodeProto, "appendChild", (original) => function (this: Node, node: Node) {
    if (isScript(node)) noteDocument(node.ownerDocument);
    return original.call(this, node as never);
  });
  patchMethod(nodeProto, "insertBefore", (original) => function (this: Node, node: Node, child: Node | null) {
    if (isScript(node)) noteDocument(node.ownerDocument);
    return original.call(this, node as never, child as never);
  });
}

function frameElements(target: Window): HTMLIFrameElement[] {
  const docs: Document[] = [];
  const push = (doc: Document | null | undefined) => {
    if (doc && !docs.includes(doc)) docs.push(doc);
  };
  try { push(target.document); } catch { /* detached */ }
  try { push(target.parent?.document); } catch { /* cross-origin */ }
  if (typeof document !== "undefined") push(document);
  const frames: HTMLIFrameElement[] = [];
  for (const doc of docs) doc.querySelectorAll("iframe").forEach((frame) => frames.push(frame as HTMLIFrameElement));
  return frames.filter((frame) => frame.contentWindow && !frame.contentWindow.closed);
}

function childSender(target: Window): Window | undefined {
  const frames = frameElements(target);
  // A script note is consumed once, so a later frame cannot inherit the view's identity.
  if (lastSender && senderStamp !== consumedStamp && frames.some((frame) => frame.contentWindow === lastSender)) {
    consumedStamp = senderStamp;
    return lastSender;
  }
  const children = frames.filter((frame) => frame.contentWindow?.parent === target);
  if (children.length === 1) return children[0].contentWindow ?? undefined;
  if (frames.length === 1) return frames[0].contentWindow ?? undefined;
  return undefined;
}

function presentedSource(sender: Window): Window {
  for (const frame of frameElements(sender.parent ?? sender)) {
    const stamped = frame as StampedFrame;
    if (stamped.contentWindow === sender && stamped[ENDPOINT]) return stamped[ENDPOINT];
  }
  return sender;
}

/**
 * Stable host endpoint for one iframe. happy-dom's srcdoc load replaces
 * contentWindow; PostMessageTransport keeps this object and send() forwards.
 */
export function harnessFrameWindow(iframe: HTMLIFrameElement): Window {
  const endpoint = {
    postMessage(message: unknown, targetOrigin?: string): void {
      const live = iframe.contentWindow;
      if (!live) throw new Error("Exact-bundle layer blocked: iframe has no window.");
      live.postMessage(message, targetOrigin ?? "*");
    },
  } as unknown as Window;
  (iframe as StampedFrame)[ENDPOINT] = endpoint;
  return endpoint;
}

function patchPostMessage(proto: WritableProto): void {
  if (proto[PATCHED]) return;
  proto[PATCHED] = true;
  const original = proto.postMessage as (this: Window, message: unknown, targetOrigin?: string, transfer?: Transferable[]) => void;
  proto.postMessage = function (this: Window, message: unknown, targetOrigin?: string, transfer?: Transferable[]) {
    const sender = childSender(this);
    if (!sender) return original.call(this, message, targetOrigin, transfer);
    const source = presentedSource(sender);
    const originalSetTimeout = this.setTimeout.bind(this);
    const originalDispatch = this.dispatchEvent.bind(this);
    this.setTimeout = ((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
      return originalSetTimeout(() => {
        this.dispatchEvent = ((event: Event) => {
          if (event.type !== "message") return originalDispatch(event);
          const incoming = event as MessageEvent;
          if (incoming.source === source) return originalDispatch(event);
          const host = this as Window & { MessageEvent?: typeof MessageEvent };
          const Ctor = host.MessageEvent ?? MessageEvent;
          const fixed = new Ctor("message", {
            data: incoming.data,
            origin: incoming.origin,
            source,
            lastEventId: incoming.lastEventId,
          });
          return originalDispatch(fixed);
        }) as Window["dispatchEvent"];
        try {
          return typeof fn === "function" ? fn(...args) : undefined;
        } finally {
          this.dispatchEvent = originalDispatch as Window["dispatchEvent"];
        }
      }, ms);
    }) as Window["setTimeout"];
    try {
      return original.call(this, message, targetOrigin, transfer);
    } finally {
      this.setTimeout = originalSetTimeout as Window["setTimeout"];
    }
  };
}

/** Rewrite this window's incoming postMessage events so source is the sending frame. */
export function installPostMessageSource(w: Window | null | undefined): void {
  if (!w) return;
  const marker = globalThis as typeof globalThis & { [HOOKS]?: boolean };
  if (!marker[HOOKS]) {
    marker[HOOKS] = true;
    installDocumentHooks(typeof document !== "undefined" ? document : w.document);
  }
  installDocumentHooks(w.document);
  patchWindowPostMessage(w);
  if (w.parent && w.parent !== w) {
    patchWindowPostMessage(w.parent);
    installDocumentHooks(w.parent.document);
  }
}

function patchWindowPostMessage(w: Window): void {
  // happy-dom copies postMessage onto the window instance. A prototype patch
  // never runs for parent.postMessage.
  const holder = (
    Object.prototype.hasOwnProperty.call(w, "postMessage") ? w : prototypeOwning(w, "postMessage")
  ) as WritableProto | null;
  if (holder) patchPostMessage(holder);
}
