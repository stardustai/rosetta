import { isObservable, toJS } from 'mobx';
import type { FrameInput, FrameView } from './contracts/frame-v1';
import type { DataRecord, Operator, PublicAnnotationInput } from './schema';

let encoder: TextEncoder | undefined;

function unwrapValue<T>(value: T): T {
  return isObservable(value) ? toJS(value) : value;
}

export function unwrapInput(
  input: PublicAnnotationInput,
): PublicAnnotationInput {
  if (
    isObservable(input) ||
    isObservable(input?.taskParams) ||
    isObservable(input?.algorithms)
  ) {
    return toJS(input);
  }
  return input;
}

export function extractOperators(
  input: PublicAnnotationInput,
  index: number,
): Operator[] {
  if (input.taskParams.type === 'include') {
    return input.taskParams.value.operators || [];
  }
  const record = input.taskParams.records[index];
  return (
    record?.metadata?.preprocessedData?.operators ??
    input.taskParams.operators ??
    []
  );
}

/**
 * Build a minimal PublicAnnotationInput for operator/algorithm configuration
 * iframes so megabytes of records, frames, and taskResults never cross the
 * MessagePort boundary when editing tool or algorithm definitions.
 */
export function projectConfigInput(
  input: PublicAnnotationInput,
  index: number,
): PublicAnnotationInput {
  const record =
    input.taskParams.type === 'include'
      ? input.taskParams.value.record
      : input.taskParams.records[index];
  const ops = unwrapValue(extractOperators(input, index));
  const algorithms =
    input.algorithms !== undefined ? unwrapValue(input.algorithms) : undefined;
  return {
    ...(algorithms !== undefined ? { algorithms } : {}),
    taskParams: {
      type: 'multiple',
      operators: ops,
      records: [
        {
          attachmentType: record?.attachmentType || 'IMAGE',
          attachment: '',
        } as DataRecord,
      ],
    },
  };
}

/**
 * Merge edits returned from an operator/algorithm configuration iframe back
 * into the full host input using shallow structural sharing (never cloning
 * large records or taskResults).
 */
export function mergeConfigInput(
  base: PublicAnnotationInput,
  index: number,
  view: Exclude<FrameView, 'annotation'>,
  incoming: PublicAnnotationInput,
): PublicAnnotationInput {
  const current = unwrapInput(base);
  if (view === 'algorithms') {
    return {
      ...current,
      algorithms: incoming.algorithms,
    };
  }
  const nextOperators = extractOperators(incoming, 0);
  if (current.taskParams.type === 'include') {
    return {
      ...current,
      taskParams: {
        ...current.taskParams,
        value: {
          ...current.taskParams.value,
          operators: nextOperators,
        },
      },
    };
  }
  const params = current.taskParams;
  const record = params.records[index];
  const updateTopLevel = params.records.length === 1;
  const updateRecordOverride =
    !!record &&
    (params.records.length > 1 ||
      !!record.metadata?.preprocessedData?.operators);
  let nextRecords = params.records;
  if (updateRecordOverride && record) {
    nextRecords = params.records.slice();
    nextRecords[index] = {
      ...record,
      metadata: {
        ...record.metadata,
        preprocessedData: {
          ...record.metadata?.preprocessedData,
          operators: nextOperators,
        },
      },
    } as DataRecord;
  }
  return {
    ...current,
    taskParams: {
      ...params,
      ...(updateTopLevel ? { operators: nextOperators } : {}),
      records: nextRecords,
    },
  };
}

export function configPayloadSignature(
  projected: PublicAnnotationInput,
  view: Exclude<FrameView, 'annotation'>,
  taskId: string,
): string {
  return JSON.stringify({
    view,
    taskId,
    input: projected,
  });
}

export function encodeFrameInput(value: FrameInput): ArrayBuffer {
  encoder ||= new TextEncoder();
  const bytes = encoder.encode(JSON.stringify(value));
  return bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
    ? bytes.buffer
    : bytes.slice().buffer;
}
