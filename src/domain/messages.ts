import { clampRatio, type Anchor, type ScrollAlignment, type ScrollTarget } from './anchor.ts';

interface RenderMessage {
  readonly type: 'render';
  readonly generation: number;
  readonly documentUri: string;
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
  readonly generation: number;
}

export type HostToWebviewMessage = RenderMessage | ScrollToMessage | FlushAnchorMessage;

interface MessageContext {
  readonly generation: number;
  readonly documentUri: string;
}

interface ReadyMessage extends MessageContext {
  readonly type: 'ready';
}

interface RenderAckMessage extends MessageContext {
  readonly type: 'renderAck';
}

interface AnchorChangedMessage extends MessageContext {
  readonly type: 'anchorChanged';
  readonly target: ScrollTarget;
}

interface AnchorFlushedMessage extends MessageContext {
  readonly type: 'anchorFlushed';
  readonly requestId: string;
  readonly target: ScrollTarget;
}

interface DoubleClickBlockMessage extends MessageContext {
  readonly type: 'doubleClickBlock';
  readonly line: number;
  readonly target: ScrollTarget;
}

interface OpenLinkMessage extends MessageContext {
  readonly type: 'openLink';
  readonly href: string;
}

interface ImageSizeMessage extends MessageContext {
  readonly type: 'imageSize';
  readonly key: string;
  readonly width: number;
  readonly height: number;
}

interface CopyCodeMessage extends MessageContext {
  readonly type: 'copyCode';
  readonly text: string;
}

export type WebviewToHostMessage =
  | ReadyMessage
  | RenderAckMessage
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

function parseGeneration(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 ? value : undefined;
}

function parseNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function parseMessageContext(raw: object): MessageContext | undefined {
  const generation = parseGeneration(getField(raw, 'generation'));
  const documentUri = parseNonEmptyString(getField(raw, 'documentUri'));
  if (generation === undefined || documentUri === undefined) {
    return undefined;
  }
  return { generation, documentUri };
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
  const context = parseMessageContext(raw);
  const html = getField(raw, 'html');
  const isEmpty = getField(raw, 'isEmpty');
  const emptyHint = getField(raw, 'emptyHint');
  const target = parseNullableScrollTarget(getField(raw, 'target'));
  const headingId = parseNullableString(getField(raw, 'headingId'));
  const preserveScroll = getField(raw, 'preserveScroll');
  if (
    context === undefined ||
    typeof html !== 'string' ||
    typeof isEmpty !== 'boolean' ||
    typeof emptyHint !== 'string' ||
    target === undefined ||
    headingId === undefined ||
    typeof preserveScroll !== 'boolean'
  ) {
    return undefined;
  }
  return {
    type: 'render',
    generation: context.generation,
    documentUri: context.documentUri,
    html,
    isEmpty,
    emptyHint,
    target,
    headingId,
    preserveScroll,
  };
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
  const requestId = parseNonEmptyString(getField(raw, 'requestId'));
  const generation = parseGeneration(getField(raw, 'generation'));
  return requestId !== undefined && generation !== undefined
    ? { type: 'flushAnchor', requestId, generation }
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

function parseImageSizeMessage(raw: object, context: MessageContext): ImageSizeMessage | undefined {
  const key = parseNonEmptyString(getField(raw, 'key'));
  const width = parsePositiveFiniteNumber(getField(raw, 'width'));
  const height = parsePositiveFiniteNumber(getField(raw, 'height'));
  if (key === undefined || width === undefined || height === undefined) {
    return undefined;
  }
  return { type: 'imageSize', ...context, key, width, height };
}

function parseDoubleClickMessage(
  raw: object,
  context: MessageContext,
): DoubleClickBlockMessage | undefined {
  const line = parseNonNegativeFiniteNumber(getField(raw, 'line'));
  const target = parseScrollTarget(getField(raw, 'target'));
  if (line === undefined || target === undefined) {
    return undefined;
  }
  return { type: 'doubleClickBlock', ...context, line: Math.floor(line), target };
}

function parseAnchorFlushedMessage(
  raw: object,
  context: MessageContext,
): AnchorFlushedMessage | undefined {
  const requestId = parseNonEmptyString(getField(raw, 'requestId'));
  const target = parseScrollTarget(getField(raw, 'target'));
  if (requestId === undefined || target === undefined) {
    return undefined;
  }
  return { type: 'anchorFlushed', ...context, requestId, target };
}

function parseOpenLinkMessage(raw: object, context: MessageContext): OpenLinkMessage | undefined {
  const href = parseNonEmptyString(getField(raw, 'href'));
  return href !== undefined ? { type: 'openLink', ...context, href } : undefined;
}

function parseCopyCodeMessage(raw: object, context: MessageContext): CopyCodeMessage | undefined {
  const text = getField(raw, 'text');
  return typeof text === 'string' ? { type: 'copyCode', ...context, text } : undefined;
}

function parseAnchorChangedMessage(
  raw: object,
  context: MessageContext,
): AnchorChangedMessage | undefined {
  const target = parseScrollTarget(getField(raw, 'target'));
  return target === undefined ? undefined : { type: 'anchorChanged', ...context, target };
}

/** Validates an untrusted message received by the host from the webview. */
export function parseWebviewToHostMessage(raw: unknown): WebviewToHostMessage | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const context = parseMessageContext(raw);
  if (context === undefined) {
    return undefined;
  }
  const type = getField(raw, 'type');
  switch (type) {
    case 'ready':
      return { type: 'ready', ...context };
    case 'renderAck':
      return { type: 'renderAck', ...context };
    case 'anchorChanged':
      return parseAnchorChangedMessage(raw, context);
    case 'anchorFlushed':
      return parseAnchorFlushedMessage(raw, context);
    case 'doubleClickBlock':
      return parseDoubleClickMessage(raw, context);
    case 'openLink':
      return parseOpenLinkMessage(raw, context);
    case 'imageSize':
      return parseImageSizeMessage(raw, context);
    case 'copyCode':
      return parseCopyCodeMessage(raw, context);
    default:
      return undefined;
  }
}
