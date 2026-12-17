import { expose, wrap, type Remote } from 'comlink';
import { t } from '../i18n';
import { FRAME_PROTOCOL } from './contracts/frame-v1';
import type {
  FrameCapability,
  FrameEditor,
  FrameHost,
  FrameMessage,
} from './contracts/frame-v1';
import type { PublicAnnotationInput } from './schema';

export interface FrameConnection {
  editor: Remote<FrameEditor>;
  capabilities: ReadonlySet<FrameCapability>;
  closed: Promise<never>;
  close(): void;
}
export function frameURL(
  address: string,
  parentOrigin: string,
  channel: string,
) {
  const url = new URL(address, window.location.href);
  if (!['http:', 'https:'].includes(url.protocol))
    throw new Error(t('The annotation service URL must use HTTP or HTTPS'));
  url.searchParams.set('parentOrigin', parentOrigin);
  url.searchParams.set('channel', channel);
  return url;
}
export function connectFrame(
  frame: HTMLIFrameElement,
  address: URL,
  channel: string,
  host: FrameHost,
  ready: (connection: FrameConnection) => void,
) {
  let connection: FrameConnection | undefined;
  let instance = '';
  const hello = () => {
    frame.contentWindow?.postMessage(
      {
        protocol: FRAME_PROTOCOL,
        type: 'hello',
        channel,
      } satisfies FrameMessage,
      address.origin,
    );
  };
  const receive = (event: MessageEvent) => {
    if (
      event.source !== frame.contentWindow ||
      event.origin !== address.origin ||
      event.data?.protocol !== FRAME_PROTOCOL ||
      event.data?.type !== 'ready' ||
      event.data?.channel !== channel ||
      typeof event.data?.instance !== 'string' ||
      !event.data.instance
    )
      return;
    if (connection && instance === event.data.instance) return;
    connection?.close();
    instance = event.data.instance;
    const rawCapabilities = Array.isArray(event.data.capabilities)
      ? event.data.capabilities.filter(
          (item: unknown): item is FrameCapability => typeof item === 'string',
        )
      : [];
    const capabilities = new Set<FrameCapability>(rawCapabilities);
    const editor = new MessageChannel();
    const parent = new MessageChannel();
    expose(host, parent.port1);
    let rejectClosed: (error: Error) => void = () => {};
    const closed = new Promise<never>((_resolve, reject) => {
      rejectClosed = reject;
    });
    void closed.catch(() => {});
    connection = {
      editor: wrap<FrameEditor>(editor.port1),
      capabilities,
      closed,
      close() {
        editor.port1.close();
        parent.port1.close();
        rejectClosed(new Error(t('The annotation page connection has closed')));
      },
    };
    frame.contentWindow!.postMessage(
      {
        protocol: FRAME_PROTOCOL,
        type: 'connect',
        channel,
        instance,
      } satisfies FrameMessage,
      address.origin,
      [editor.port2, parent.port2],
    );
    ready(connection);
  };
  window.addEventListener('message', receive);
  frame.addEventListener('load', hello);
  hello();
  return () => {
    window.removeEventListener('message', receive);
    frame.removeEventListener('load', hello);
    connection?.close();
  };
}

const RESOURCE_PROTOCOLS = new Set([
  'http:',
  'https:',
  'local:',
  'oss:',
  'obs:',
  'tos:',
]);
const RESOURCE_PREFIX = /^(?:https?:|local:|oss:|obs:|tos:|\/|data:)/;

/**
 * Pre-index referenced URLs and directory prefixes once per input object so
 * repeated resource checks across large multi-frame sequences are O(1) instead
 * of rescanning the full input tree on every asset request.
 */
export function createResourceMatcher(
  input: PublicAnnotationInput,
): (url: string) => boolean {
  const exact = new Set<string>();
  const directories = new Map<string, Set<string>>();
  const base =
    typeof window === 'undefined'
      ? 'https://host.invalid/'
      : window.location.href;
  const stack: unknown[] = [input];
  while (stack.length) {
    const value = stack.pop();
    if (typeof value === 'string') {
      if (!RESOURCE_PREFIX.test(value)) continue;
      if (exact.has(value)) continue;
      exact.add(value);
      try {
        const reference = new URL(value, base);
        if (!RESOURCE_PROTOCOLS.has(reference.protocol)) continue;
        const originKey = `${reference.protocol}//${reference.host}`;
        const directory =
          reference.protocol === 'local:'
            ? '/'
            : reference.pathname.slice(
                0,
                reference.pathname.lastIndexOf('/') + 1,
              );
        let bucket = directories.get(originKey);
        if (!bucket) {
          bucket = new Set<string>();
          directories.set(originKey, bucket);
        }
        bucket.add(directory);
      } catch {
        // Ignore unparseable strings; exact set still allows literal matches.
      }
    } else if (Array.isArray(value)) {
      if (value.length && typeof value[0] === 'number') continue;
      for (let i = value.length - 1; i >= 0; i--) {
        const item = value[i];
        if (item && (typeof item === 'object' || typeof item === 'string')) {
          stack.push(item);
        }
      }
    } else if (value && typeof value === 'object') {
      const record = value as Record<string, unknown>;
      for (const key in record) {
        if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
        const child = record[key];
        if (child && (typeof child === 'object' || typeof child === 'string')) {
          stack.push(child);
        }
      }
    }
  }
  return (url: string) => {
    if (exact.has(url)) return true;
    try {
      const requested = new URL(url, base);
      if (!RESOURCE_PROTOCOLS.has(requested.protocol)) return false;
      const bucket = directories.get(
        `${requested.protocol}//${requested.host}`,
      );
      if (!bucket) return false;
      if (decodeURIComponent(requested.pathname).split('/').includes('..'))
        return false;
      for (const directory of bucket) {
        if (requested.pathname.startsWith(directory)) return true;
      }
      return false;
    } catch {
      return false;
    }
  };
}

export function resourceIsReferenced(
  input: PublicAnnotationInput,
  url: string,
): boolean {
  return createResourceMatcher(input)(url);
}
