import { DownloadOutlined, UploadOutlined } from '@ant-design/icons';
import { json } from '@codemirror/lang-json';
import { atomone } from '@uiw/codemirror-theme-atomone';
import CodeMirror from '@uiw/react-codemirror';
import type { ReactCodeMirrorRef } from '@uiw/react-codemirror';
import { Alert, Button, message } from 'antd';
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  extractOperators,
  mergeConfigInput,
} from '../../annotation/framePayload';
import type {
  Operator,
  ProjectAlgorithm,
  PublicAnnotationInput,
} from '../../annotation/schema';
import { t, useLanguage } from '../../i18n';
import { formatSize } from '../../localData/files';

const LARGE_JSON_LENGTH = 512 * 1024;
const VERY_LARGE_JSON_LENGTH = 4 * 1024 * 1024;

type SizeTier = 'normal' | 'large' | 'very-large';
type EditorMode = 'raw' | 'config';

const FULL_BASIC_SETUP = {
  lineNumbers: true,
  foldGutter: true,
  dropCursor: false,
  allowMultipleSelections: false,
  indentOnInput: true,
  bracketMatching: true,
  closeBrackets: true,
  autocompletion: true,
  highlightSelectionMatches: false,
  searchKeymap: false,
};

const LIGHTWEIGHT_BASIC_SETUP = {
  lineNumbers: true,
  foldGutter: false,
  dropCursor: false,
  allowMultipleSelections: false,
  indentOnInput: false,
  bracketMatching: false,
  closeBrackets: false,
  autocompletion: false,
  highlightSelectionMatches: false,
  searchKeymap: false,
};

function serializeCompact(value: string | PublicAnnotationInput): string {
  if (typeof value === 'string') return value;
  return JSON.stringify(value) ?? '';
}

function serializeConfigSection(
  value: PublicAnnotationInput,
  activeRecordIndex: number,
): string {
  const section: {
    operators: Operator[];
    algorithms?: ProjectAlgorithm[];
  } = {
    operators: extractOperators(value, activeRecordIndex),
  };
  if (value.algorithms !== undefined) {
    section.algorithms = value.algorithms;
  }
  return JSON.stringify(section, null, 2);
}

interface SnapshotState {
  tier: SizeTier;
  size: number;
  mode: EditorMode;
  doc: string;
}

function createInitialSnapshot(
  value: string | PublicAnnotationInput,
  activeRecordIndex: number,
): SnapshotState {
  const compact = serializeCompact(value);
  const size = compact.length;
  if (size <= LARGE_JSON_LENGTH) {
    const doc =
      typeof value === 'string' ? value : JSON.stringify(value, null, 2) ?? '';
    return { tier: 'normal', size, mode: 'raw', doc };
  }
  if (size <= VERY_LARGE_JSON_LENGTH) {
    return { tier: 'large', size, mode: 'raw', doc: compact };
  }
  if (typeof value !== 'string' && value?.taskParams) {
    return {
      tier: 'very-large',
      size,
      mode: 'config',
      doc: serializeConfigSection(value, activeRecordIndex),
    };
  }
  return { tier: 'very-large', size, mode: 'raw', doc: compact };
}

const JsonEditor = forwardRef<
  {
    jsonEditor: () => ReactCodeMirrorRef | null;
    set(newValue: unknown): void;
    isFocused: () => boolean;
  },
  {
    value?: string | PublicAnnotationInput;
    isEcho?: boolean;
    activeRecordIndex?: number;
    onChange: (v: string) => void;
    onApplyObject?: (input: PublicAnnotationInput) => void;
  }
>(
  (
    { value = '', isEcho = false, activeRecordIndex = 0, onChange, onApplyObject },
    ref,
  ) => {
    useLanguage();
    const editorRef = useRef<ReactCodeMirrorRef>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const lastExternalValue = useRef<string | PublicAnnotationInput>(value);
    const lastExternalIndex = useRef(activeRecordIndex);
    const [snapshot, setSnapshot] = useState<SnapshotState>(() =>
      createInitialSnapshot(value, activeRecordIndex),
    );
    const currentTextRef = useRef(snapshot.doc);
    const [dirty, setDirty] = useState(false);
    const [parseError, setParseError] = useState('');
    const jsonExtensions = useMemo(() => [json()], []);
    const plainExtensions = useMemo(() => [], []);

    const isObjectInput =
      typeof value !== 'string' && value != null && 'taskParams' in value;

    useEffect(() => {
      if (
        value === lastExternalValue.current &&
        activeRecordIndex === lastExternalIndex.current
      ) {
        return;
      }
      lastExternalValue.current = value;
      lastExternalIndex.current = activeRecordIndex;
      if (isEcho) {
        return;
      }
      const next = createInitialSnapshot(value, activeRecordIndex);
      currentTextRef.current = next.doc;
      setSnapshot(next);
      setDirty(false);
      setParseError('');
    }, [value, activeRecordIndex, isEcho]);

    const applyConfigText = useCallback(
      (text: string) => {
        if (!isObjectInput) return;
        try {
          const parsed = JSON.parse(text) as {
            operators?: Operator[];
            algorithms?: ProjectAlgorithm[];
          };
          if (!parsed || typeof parsed !== 'object') {
            throw new Error(t('Enter valid PublicAnnotationInput JSON'));
          }
          let next = value;
          if (Array.isArray(parsed.operators)) {
            next = mergeConfigInput(next, activeRecordIndex, 'operators', {
              taskParams: {
                type: 'multiple',
                operators: parsed.operators,
                records: [],
              },
            });
          }
          if (parsed.algorithms !== undefined) {
            next = mergeConfigInput(next, activeRecordIndex, 'algorithms', {
              algorithms: parsed.algorithms,
              taskParams: { type: 'multiple', operators: [], records: [] },
            });
          }
          setParseError('');
          setDirty(false);
          if (onApplyObject) onApplyObject(next);
          else onChange(JSON.stringify(next));
        } catch (error) {
          setParseError((error as Error).message);
        }
      },
      [isObjectInput, value, activeRecordIndex, onApplyObject, onChange],
    );

    const applyRawText = useCallback(() => {
      const text = currentTextRef.current;
      try {
        const parsed = JSON.parse(text) as PublicAnnotationInput;
        if (!parsed?.taskParams) {
          throw new Error(
            t('JSON must contain valid PublicAnnotationInput.taskParams'),
          );
        }
        setParseError('');
        setDirty(false);
        if (onApplyObject) onApplyObject(parsed);
        else onChange(text);
        message.success(t('JSON applied'));
      } catch (error) {
        setParseError((error as Error).message);
      }
    }, [onApplyObject, onChange]);

    const handleChange = useCallback(
      (val: string) => {
        currentTextRef.current = val;
        if (snapshot.mode === 'config') {
          setDirty(true);
          applyConfigText(val);
          return;
        }
        if (snapshot.tier === 'normal') {
          onChange?.(val);
          return;
        }
        setDirty(true);
      },
      [snapshot.mode, snapshot.tier, applyConfigText, onChange],
    );

    const switchMode = useCallback(
      (nextMode: EditorMode) => {
        if (nextMode === snapshot.mode) return;
        const nextDoc =
          nextMode === 'config' && isObjectInput
            ? serializeConfigSection(value, activeRecordIndex)
            : serializeCompact(value);
        currentTextRef.current = nextDoc;
        setSnapshot((prev) => ({
          ...prev,
          mode: nextMode,
          doc: nextDoc,
        }));
        setDirty(false);
        setParseError('');
      },
      [snapshot.mode, isObjectInput, value, activeRecordIndex],
    );

    const formatCurrentRaw = useCallback(() => {
      try {
        const parsed = JSON.parse(currentTextRef.current);
        const formatted = JSON.stringify(parsed, null, 2);
        currentTextRef.current = formatted;
        setSnapshot((prev) => ({ ...prev, doc: formatted }));
        setParseError('');
      } catch (error) {
        setParseError((error as Error).message);
      }
    }, []);

    const downloadFullJson = useCallback(() => {
      const content =
        snapshot.mode === 'raw' && dirty
          ? currentTextRef.current
          : serializeCompact(value);
      const blob = new Blob([content], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'annotation-input.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }, [snapshot.mode, dirty, value]);

    const importJsonFile = useCallback(
      async (file: File) => {
        try {
          const text = await file.text();
          const parsed = JSON.parse(text) as PublicAnnotationInput;
          if (!parsed?.taskParams) {
            throw new Error(
              t('JSON must contain valid PublicAnnotationInput.taskParams'),
            );
          }
          setParseError('');
          setDirty(false);
          if (onApplyObject) onApplyObject(parsed);
          else onChange(text);
          const next = createInitialSnapshot(parsed, activeRecordIndex);
          lastExternalValue.current = parsed;
          currentTextRef.current = next.doc;
          setSnapshot(next);
          message.success(t('JSON applied'));
        } catch (error) {
          setParseError((error as Error).message);
        }
      },
      [activeRecordIndex, onApplyObject, onChange],
    );

    useImperativeHandle(
      ref,
      () => ({
        jsonEditor: () => editorRef.current,
        set(newValue: unknown) {
          const next = createInitialSnapshot(
            (typeof newValue === 'string'
              ? newValue
              : (newValue as PublicAnnotationInput)) ?? '',
            activeRecordIndex,
          );
          currentTextRef.current = next.doc;
          setSnapshot(next);
          setDirty(false);
          setParseError('');
        },
        isFocused() {
          return editorRef.current?.view?.hasFocus || false;
        },
      }),
      [activeRecordIndex],
    );

    const isLightweightRaw =
      snapshot.mode === 'raw' && snapshot.tier !== 'normal';

    return (
      <div className="flex flex-col h-full min-h-0">
        {snapshot.tier !== 'normal' && (
          <div className="mb-2 flex flex-col gap-2">
            <Alert
              type="info"
              showIcon
              message={
                snapshot.mode === 'config'
                  ? t(
                      'Large JSON ({{v0}}). Editing tools & algorithms JSON directly keeps the page responsive.',
                      { v0: formatSize(snapshot.size) },
                    )
                  : t(
                      'Large JSON ({{v0}}). Heavy editor features are disabled to prevent lag.',
                      { v0: formatSize(snapshot.size) },
                    )
              }
              action={
                <div className="flex flex-wrap items-center gap-2">
                  {isObjectInput && (
                    <>
                      <Button
                        size="small"
                        type={snapshot.mode === 'config' ? 'primary' : 'default'}
                        onClick={() => switchMode('config')}
                      >
                        {t('Tools & algorithms JSON')}
                      </Button>
                      <Button
                        size="small"
                        type={snapshot.mode === 'raw' ? 'primary' : 'default'}
                        onClick={() => switchMode('raw')}
                      >
                        {t('Full raw JSON')}
                      </Button>
                    </>
                  )}
                  {snapshot.mode === 'raw' &&
                    snapshot.tier === 'large' && (
                      <Button size="small" onClick={formatCurrentRaw}>
                        {t('Format JSON')}
                      </Button>
                    )}
                  {snapshot.mode === 'raw' && (
                    <Button
                      size="small"
                      type="primary"
                      disabled={!dirty}
                      onClick={applyRawText}
                    >
                      {t('Apply JSON')}
                    </Button>
                  )}
                  <Button
                    size="small"
                    icon={<DownloadOutlined />}
                    onClick={downloadFullJson}
                  >
                    {t('Download JSON')}
                  </Button>
                  <Button
                    size="small"
                    icon={<UploadOutlined />}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    {t('Import JSON file')}
                  </Button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".json,application/json"
                    hidden
                    onChange={(event) => {
                      const file = event.target.files?.[0];
                      if (file) void importJsonFile(file);
                      event.target.value = '';
                    }}
                  />
                </div>
              }
            />
            {parseError && <Alert type="error" showIcon message={parseError} />}
          </div>
        )}
        <div className="flex-1 min-h-0 overflow-hidden">
          <CodeMirror
            ref={editorRef}
            value={snapshot.doc}
            height="100%"
            style={{ height: '100%' }}
            theme={atomone}
            extensions={isLightweightRaw ? plainExtensions : jsonExtensions}
            onChange={handleChange}
            basicSetup={
              isLightweightRaw ? LIGHTWEIGHT_BASIC_SETUP : FULL_BASIC_SETUP
            }
          />
        </div>
      </div>
    );
  },
);

export default JsonEditor;
