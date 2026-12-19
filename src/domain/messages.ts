import { clampRatio, type Anchor, type ScrollAlignment, type ScrollTarget } from './anchor.ts';

interface RenderMessage {
  readonly type: 'render';
  readonly html: string;
  readonly isEmpty: boolean;
  readonly emptyHint: string;
  readonly target: ScrollTarget | null;
  readonly headingId: string | null;
  readonly preserveScroll: boolean;
}

interface ScrollToMessage {
  readonly type: 'scrollTo';
  readonly target: ScrollTarget | null;
  readonly headingId: string | null;
}

interface FlushAnchorMessage {
  readonly type: 'flushAnchor';
  readonly requestId: string;
}

export type HostToWebviewMessage = RenderMessage | ScrollToMessage | FlushAnchorMessage;

interface ReadyMessage {
  readonly type: 'ready';
}

interface AnchorChangedMessage {
  readonly type: 'anchorChanged';
  readonly target: ScrollTarget;
}

interface AnchorFlushedMessage {
  readonly type: 'anchorFlushed';
  readonly requestId: string;
  readonly target: ScrollTarget;
}

interface DoubleClickBlockMessage {
  readonly type: 'doubleClickBlock';
  readonly line: number;
  readonly target: ScrollTarget;
}

interface OpenLinkMessage {
  readonly type: 'openLink';
  readonly href: string;
}

interface ImageSizeMessage {
  readonly type: 'imageSize';
  readonly key: string;
  readonly width: number;
  readonly height: number;
}

interface CopyCodeMessage {
  readonly type: 'copyCode';
  readonly text: string;
}

export type WebviewToHostMessage =
  | ReadyMessage
  | AnchorChangedMessage
  | AnchorFlushedMessage
  | DoubleClickBlockMessage
  | OpenLinkMessage
  | ImageSizeMessage
  | CopyCodeMessage;

function getField(value: object, key: string): unknown {
  return Reflect.get(value, key);
}

function isRecord(value: unknown): value is object {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseNonNegativeFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function parsePositiveFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

function parseAlignment(value: unknown): ScrollAlignment | undefined {
  return value === 'top' || value === 'baseline' ? value : undefined;
}

function parseNullableString(value: unknown): string | null | undefined {
  if (value === null || typeof value === 'string') {
    return value;
  }
  return undefined;
}

function parseAnchor(raw: unknown): Anchor | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const line = parseNonNegativeFiniteNumber(getField(raw, 'line'));
  const rawRatio = getField(raw, 'ratio');
  if (line === undefined || typeof rawRatio !== 'number' || !Number.isFinite(rawRatio)) {
    return undefined;
  }
  if (rawRatio < 0 || rawRatio >= 1) {
    return undefined;
  }
  return { line: Math.floor(line), ratio: clampRatio(rawRatio) };
}

function parseScrollTarget(raw: unknown): ScrollTarget | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const anchor = parseAnchor(getField(raw, 'anchor'));
  const alignment = parseAlignment(getField(raw, 'alignment'));
  if (anchor === undefined || alignment === undefined) {
    return undefined;
  }
  return { anchor, alignment };
}

function parseNullableScrollTarget(raw: unknown): ScrollTarget | null | undefined {
  if (raw === null) {
    return null;
  }
  return parseScrollTarget(raw);
}

function parseRenderMessage(raw: object): RenderMessage | undefined {
  const html = getField(raw, 'html');
  const isEmpty = getField(raw, 'isEmpty');
  const emptyHint = getField(raw, 'emptyHint');
  const target = parseNullableScrollTarget(getField(raw, 'target'));
  const headingId = parseNullableString(getField(raw, 'headingId'));
  const preserveScroll = getField(raw, 'preserveScroll');
  if (
    typeof html !== 'string' ||
    typeof isEmpty !== 'boolean' ||
    typeof emptyHint !== 'string' ||
    target === undefined ||
    headingId === undefined ||
    typeof preserveScroll !== 'boolean'
  ) {
    return undefined;
  }
  return { type: 'render', html, isEmpty, emptyHint, target, headingId, preserveScroll };
}

function parseScrollToMessage(raw: object): ScrollToMessage | undefined {
  const target = parseNullableScrollTarget(getField(raw, 'target'));
  const headingId = parseNullableString(getField(raw, 'headingId'));
  if (target === undefined || headingId === undefined) {
    return undefined;
  }
  return { type: 'scrollTo', target, headingId };
}

function parseFlushAnchorMessage(raw: object): FlushAnchorMessage | undefined {
  const requestId = getField(raw, 'requestId');
  return typeof requestId === 'string' && requestId.length > 0
    ? { type: 'flushAnchor', requestId }
    : undefined;
}

/** Validates an untrusted message received by the webview from the host. */
export function parseHostToWebviewMessage(raw: unknown): HostToWebviewMessage | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const type = getField(raw, 'type');
  if (type === 'render') {
    return parseRenderMessage(raw);
  }
  if (type === 'scrollTo') {
    return parseScrollToMessage(raw);
  }
  if (type === 'flushAnchor') {
    return parseFlushAnchorMessage(raw);
  }
  return undefined;
}

function parseImageSizeMessage(raw: object): ImageSizeMessage | undefined {
  const key = getField(raw, 'key');
  const width = parsePositiveFiniteNumber(getField(raw, 'width'));
  const height = parsePositiveFiniteNumber(getField(raw, 'height'));
  if (typeof key !== 'string' || key.length === 0 || width === undefined || height === undefined) {
    return undefined;
  }
  return { type: 'imageSize', key, width, height };
}

function parseDoubleClickMessage(raw: object): DoubleClickBlockMessage | undefined {
  const line = parseNonNegativeFiniteNumber(getField(raw, 'line'));
  const target = parseScrollTarget(getField(raw, 'target'));
  if (line === undefined || target === undefined) {
    return undefined;
  }
  return { type: 'doubleClickBlock', line: Math.floor(line), target };
}

function parseAnchorFlushedMessage(raw: object): AnchorFlushedMessage | undefined {
  const requestId = getField(raw, 'requestId');
  const target = parseScrollTarget(getField(raw, 'target'));
  if (typeof requestId !== 'string' || requestId.length === 0 || target === undefined) {
    return undefined;
  }
  return { type: 'anchorFlushed', requestId, target };
}

function parseOpenLinkMessage(raw: object): OpenLinkMessage | undefined {
  const href = getField(raw, 'href');
  return typeof href === 'string' && href.length > 0 ? { type: 'openLink', href } : undefined;
}

function parseCopyCodeMessage(raw: object): CopyCodeMessage | undefined {
  const text = getField(raw, 'text');
  return typeof text === 'string' ? { type: 'copyCode', text } : undefined;
}

function parseAnchorChangedMessage(raw: object): AnchorChangedMessage | undefined {
  const target = parseScrollTarget(getField(raw, 'target'));
  return target === undefined ? undefined : { type: 'anchorChanged', target };
}

/** Validates an untrusted message received by the host from the webview. */
export function parseWebviewToHostMessage(raw: unknown): WebviewToHostMessage | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const type = getField(raw, 'type');
  switch (type) {
    case 'ready':
      return { type: 'ready' };
    case 'anchorChanged':
      return parseAnchorChangedMessage(raw);
    case 'anchorFlushed':
      return parseAnchorFlushedMessage(raw);
    case 'doubleClickBlock':
      return parseDoubleClickMessage(raw);
    case 'openLink':
      return parseOpenLinkMessage(raw);
    case 'imageSize':
      return parseImageSizeMessage(raw);
    case 'copyCode':
      return parseCopyCodeMessage(raw);
    default:
      return undefined;
  }
}
