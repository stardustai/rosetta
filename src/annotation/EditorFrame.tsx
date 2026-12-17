import { Alert, Button, Spin } from 'antd';
import { transfer } from 'comlink';
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import { normalizeLanguage, t, useLanguage } from '../i18n';
import {
  annotationConfiguration as configuration,
  fetchResourceURL,
} from './configuration';
import {
  connectFrame,
  createResourceMatcher,
  frameURL,
} from './connectFrame';
import type { FrameConnection } from './connectFrame';
import type {
  FrameHost,
  FrameInput,
  FrameLanguage,
  FrameView,
  RosettaAnnotationDraft,
} from './contracts/frame-v1';
import {
  configPayloadSignature,
  encodeFrameInput,
  mergeConfigInput,
  projectConfigInput,
  unwrapInput,
} from './framePayload';
import type { PublicAnnotationInput, TaskParams, TaskResult } from './schema';

export interface RosettaAnnotationProps {
  language?: FrameLanguage;
  input: PublicAnnotationInput;
  taskId?: string;
  initialIndex?: number;
  onChangeIndex?: (index: number) => void;
  onSave?: (
    result: TaskResult,
    params: TaskParams,
    index: number,
    draft?: RosettaAnnotationDraft,
  ) => Promise<void>;
  onProtectionSave?: (draft: RosettaAnnotationDraft) => Promise<void>;
  onBlockingDialogChange?: (open: boolean) => void;
}
export interface RosettaAnnotationHandle {
  captureDraft(): Promise<RosettaAnnotationDraft>;
  authorizeSave(): Promise<string>;
  confirmSave(id: string): Promise<void>;
  authorizeExport(): Promise<void>;
}
interface FrameProps extends RosettaAnnotationProps {
  view: FrameView;
  onInputChange?: (input: PublicAnnotationInput) => void;
  onConfigurationSave?: () => Promise<void>;
}

interface SyncedAnnotationState {
  input: PublicAnnotationInput;
  index: number;
  taskId: string;
  view: FrameView;
}

async function sendFrameInput(
  connection: FrameConnection,
  method: 'initialize' | 'updateInput',
  payload: FrameInput,
): Promise<void> {
  if (
    payload.view === 'annotation' &&
    connection.capabilities.has('encoded-input')
  ) {
    const buffer = encodeFrameInput(payload);
    const encodedMethod =
      method === 'initialize' ? 'initializeEncoded' : 'updateInputEncoded';
    const invoke = connection.editor[encodedMethod];
    if (invoke) {
      await invoke(transfer(buffer, [buffer]));
      return;
    }
  }
  await connection.editor[method](payload);
}

const EditorFrame = forwardRef<RosettaAnnotationHandle, FrameProps>(
  function EditorFrame(props, ref) {
    const currentLanguage = useLanguage();
    const language = normalizeLanguage(props.language || currentLanguage);
    const initialLanguage = useRef(language);
    const frame = useRef<HTMLIFrameElement>(null);
    const latest = useRef(props);
    latest.current = props;
    const latestLanguage = useRef(language);
    latestLanguage.current = language;
    const remote = useRef<FrameConnection>();
    const exited = useRef(false);
    const syncedConfig = useRef('');
    const syncedAnnotation = useRef<SyncedAnnotationState | null>(null);
    const resourceMatcher = useRef<{
      input?: PublicAnnotationInput;
      match?: (url: string) => boolean;
    }>({});
    const generated = useRef(new Set<string>());
    const waiters = useRef(new Set<(value?: FrameConnection) => void>());
    const [attempt, retry] = useState(0);
    const [status, setStatus] = useState('loading');
    const [error, setError] = useState('');
    const [channel] = useState(() => crypto.randomUUID());
    const address = frameURL(
      (() => {
        const url = new URL(
          configuration.frameURL || 'http://127.0.0.1:4175/',
          window.location.href,
        );
        url.searchParams.set('lng', initialLanguage.current);
        return url.href;
      })(),
      window.location.origin,
      `${channel}-${attempt}`,
    );

    const buildPayload = (): {
      payload: FrameInput;
      configSignature: string;
      annotationState: SyncedAnnotationState | null;
    } => {
      const current = latest.current;
      const index = current.initialIndex || 0;
      const taskId = current.taskId || channel;
      if (current.view === 'annotation') {
        return {
          payload: {
            input: unwrapInput(current.input),
            index,
            view: 'annotation',
            taskId,
            language: latestLanguage.current,
          },
          configSignature: '',
          annotationState: {
            input: current.input,
            index,
            taskId,
            view: 'annotation',
          },
        };
      }
      const projected = projectConfigInput(current.input, index);
      return {
        payload: {
          input: projected,
          index: 0,
          view: current.view,
          taskId,
          language: latestLanguage.current,
        },
        configSignature: configPayloadSignature(projected, current.view, taskId),
        annotationState: null,
      };
    };

    const isReferenced = (url: string) => {
      const currentInput = latest.current.input;
      if (
        resourceMatcher.current.input !== currentInput ||
        !resourceMatcher.current.match
      ) {
        resourceMatcher.current = {
          input: currentInput,
          match: createResourceMatcher(currentInput),
        };
      }
      return resourceMatcher.current.match(url);
    };

    async function ready() {
      if (status === 'exited')
        throw new Error(t('The annotation page has exited. Open it again'));
      if (remote.current) return remote.current;
      return new Promise<FrameConnection>((resolve, reject) => {
        const finish = (connection?: FrameConnection) => {
          clearTimeout(timer);
          waiters.current.delete(finish);
          if (connection) resolve(connection);
          else
            reject(
              new Error(t('The annotation service is not ready or has closed')),
            );
        };
        const timer = setTimeout(() => finish(), 15000);
        waiters.current.add(finish);
      });
    }
    async function call<T>(
      operation: (connection: FrameConnection) => Promise<T>,
    ) {
      const connection = await ready();
      return Promise.race([operation(connection), connection.closed]);
    }
    useEffect(() => {
      const connection = remote.current;
      if (!connection || status !== 'ready') return;
      // Language updates must not call updateInput: older editors reset their model there.
      const update = connection.editor.setLanguage as
        | ((language: FrameLanguage) => Promise<void>)
        | undefined;
      if (update) void Promise.resolve(update(language)).catch(() => {});
    }, [language, status]);
    useImperativeHandle(ref, () => ({
      captureDraft: () =>
        call((connection) => connection.editor.captureDraft()),
      authorizeSave: () =>
        call((connection) => connection.editor.authorizeSave()),
      confirmSave: (id) =>
        call((connection) => connection.editor.confirmSave(id)),
      authorizeExport: () =>
        call((connection) => connection.editor.authorizeExport()),
    }));
    useEffect(() => {
      let disposed = false;
      exited.current = false;
      syncedConfig.current = '';
      syncedAnnotation.current = null;
      setError('');
      setStatus('loading');
      const timeout = setTimeout(() => {
        if (!remote.current)
          setError(
            t(
              'Cannot connect to the annotation service. Check its URL or try again',
            ),
          );
      }, 15000);
      const applyIncomingConfig = (incoming: PublicAnnotationInput) => {
        const current = latest.current;
        const index = current.initialIndex || 0;
        const taskId = current.taskId || channel;
        if (current.view === 'annotation') {
          syncedAnnotation.current = {
            input: incoming,
            index,
            taskId,
            view: 'annotation',
          };
          return incoming;
        }
        const merged = mergeConfigInput(
          current.input,
          index,
          current.view,
          incoming,
        );
        syncedConfig.current = configPayloadSignature(
          projectConfigInput(merged, index),
          current.view,
          taskId,
        );
        return merged;
      };
      const host: FrameHost = {
        async blockingDialogChanged(open) {
          latest.current.onBlockingDialogChange?.(open);
        },
        save: async (...args) => {
          if (!latest.current.onSave)
            throw new Error(t('No save handler is configured'));
          await latest.current.onSave(...args);
        },
        recover: async (draft) => {
          if (!latest.current.onProtectionSave)
            throw new Error(t('No draft recovery handler is configured'));
          await latest.current.onProtectionSave(draft);
        },
        changeInput: async (input) => {
          const next = applyIncomingConfig(input);
          latest.current.onInputChange?.(next);
        },
        saveConfiguration: async (input) => {
          const next = applyIncomingConfig(input);
          latest.current.onInputChange?.(next);
          await latest.current.onConfigurationSave?.();
        },
        changeIndex: async (index) => {
          if (syncedAnnotation.current) {
            syncedAnnotation.current = {
              ...syncedAnnotation.current,
              index,
            };
          }
          latest.current.onChangeIndex?.(index);
        },
        resolveResource: async (url) => {
          if (!generated.current.has(url) && !isReferenced(url))
            throw new Error(
              t('This resource does not belong to the current annotation data'),
            );
          if (configuration.readResource)
            return configuration.readResource(url);
          return fetchResourceURL(url);
        },
        saveFile: async (blob, filename) => {
          if (!configuration.saveFile)
            throw new Error(t('No file save handler is configured'));
          const url = await configuration.saveFile(blob, filename);
          generated.current.add(url);
          return url;
        },
        exiting: async () => {
          exited.current = true;
          latest.current.onBlockingDialogChange?.(false);
          setStatus('exited');
        },
      };
      const stop = connectFrame(
        frame.current!,
        address,
        `${channel}-${attempt}`,
        host,
        (connection) => {
          void connection.closed.catch(() => {
            if (!disposed && remote.current === connection) {
              remote.current = undefined;
              latest.current.onBlockingDialogChange?.(false);
              if (!exited.current) {
                setStatus('loading');
                setError(
                  t(
                    'The annotation service connection was interrupted. Open it again',
                  ),
                );
              }
            }
          });
          const initial = buildPayload();
          void Promise.race([
            sendFrameInput(connection, 'initialize', initial.payload),
            connection.closed,
          ])
            .then(() => {
              if (disposed) return;
              remote.current = connection;
              syncedConfig.current = initial.configSignature;
              syncedAnnotation.current = initial.annotationState;
              clearTimeout(timeout);
              setError('');
              setStatus('ready');
              waiters.current.forEach((finish) => finish(connection));
            })
            .catch(
              (failure) =>
                !disposed && setError(String(failure.message || failure)),
            );
        },
      );
      return () => {
        disposed = true;
        latest.current.onBlockingDialogChange?.(false);
        clearTimeout(timeout);
        stop();
        remote.current = undefined;
        waiters.current.forEach((finish) => finish());
        void configuration
          .releaseFiles?.([...generated.current])
          .catch(() => {});
      };
    }, [address.href, attempt]);

    useEffect(() => {
      if (!remote.current || status !== 'ready') return;
      if (props.view === 'annotation') {
        const index = props.initialIndex || 0;
        const taskId = props.taskId || channel;
        const previous = syncedAnnotation.current;
        if (
          previous &&
          previous.input === props.input &&
          previous.index === index &&
          previous.taskId === taskId &&
          previous.view === props.view
        ) {
          return;
        }
        const next = buildPayload();
        syncedAnnotation.current = next.annotationState;
        void sendFrameInput(remote.current, 'updateInput', next.payload).catch(
          (failure) => setError(failure.message),
        );
        return;
      }
      const next = buildPayload();
      if (next.configSignature === syncedConfig.current) return;
      syncedConfig.current = next.configSignature;
      void sendFrameInput(remote.current, 'updateInput', next.payload).catch(
        (failure) => setError(failure.message),
      );
    }, [props.input, props.initialIndex, props.view, props.taskId, status]);

    return (
      <div
        className="rosetta-frame"
        style={{
          display: 'flex',
          flexDirection: 'column',
          flex: 1,
          height: '100%',
          minHeight: 0,
          position: 'relative',
        }}
      >
        {(error || status === 'exited') && (
          <Alert
            type={error ? 'error' : 'info'}
            message={
              error ||
              t(
                'The annotation page has exited. The draft is saved on this device',
              )
            }
            action={
              <Button onClick={() => retry((value) => value + 1)}>
                {t('Reopen')}
              </Button>
            }
          />
        )}
        {status === 'loading' && !error && (
          <div
            style={{
              position: 'absolute',
              inset: 0,
              display: 'grid',
              placeItems: 'center',
              pointerEvents: 'none',
            }}
          >
            <Spin />
          </div>
        )}
        <iframe
          ref={frame}
          src={address.href}
          title={
            props.view === 'annotation'
              ? t('Rosetta annotation workspace')
              : props.view === 'operators'
              ? t('Annotation tool configuration')
              : t('Algorithm assistance configuration')
          }
          allow="fullscreen; clipboard-write"
          style={{
            width: '100%',
            height: '100%',
            flex: 1,
            minHeight: 0,
            border: 0,
            display: status === 'exited' ? 'none' : 'block',
          }}
        />
      </div>
    );
  },
);
export const RosettaAnnotation = forwardRef<
  RosettaAnnotationHandle,
  RosettaAnnotationProps
>((props, ref) => <EditorFrame {...props} ref={ref} view="annotation" />);
export function OperatorsEditor({
  onProtectionSave,
  ...props
}: Pick<FrameProps, 'input' | 'onInputChange' | 'initialIndex'> & {
  onProtectionSave?: () => Promise<void>;
}) {
  return (
    <EditorFrame
      {...props}
      onConfigurationSave={onProtectionSave}
      view="operators"
    />
  );
}
export function AlgorithmEditor(
  props: Pick<FrameProps, 'input' | 'onInputChange' | 'initialIndex'>,
) {
  return <EditorFrame {...props} view="algorithms" />;
}
