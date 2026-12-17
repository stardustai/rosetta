import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createResourceMatcher } from '../src/annotation/connectFrame';
import {
  encodeFrameInput,
  mergeConfigInput,
  projectConfigInput,
} from '../src/annotation/framePayload';
import type { FrameInput } from '../src/annotation/contracts/frame-v1';
import type { PublicAnnotationInput } from '../src/annotation/schema';

test('projectConfigInput strips large records and taskResults while preserving config metadata', () => {
  const heavyAttachments = Array.from({ length: 1000 }, (_, i) => ({
    url: `oss://bucket/scene/frame-${i}.pcd`,
    points: [i, i + 1, i + 2],
  }));
  const heavyResult = {
    annotations: Array.from({ length: 2000 }, (_, i) => ({ id: `a-${i}` })),
    notes: [],
    issues: [],
  };
  const input = {
    algorithms: [{ id: 1, name: 'SAM' }],
    taskParams: {
      type: 'multiple',
      operators: [{ key: 'car', label: 'Car' }],
      records: [
        {
          attachmentType: 'POINTCLOUD_SEQUENCE',
          attachment: heavyAttachments,
        },
      ],
      taskResults: [heavyResult],
    },
  } as unknown as PublicAnnotationInput;

  const projected = projectConfigInput(input, 0);
  assert.equal(projected.taskParams.type, 'multiple');
  assert.equal(projected.taskParams.records.length, 1);
  assert.equal(
    projected.taskParams.records[0].attachmentType,
    'POINTCLOUD_SEQUENCE',
  );
  assert.equal(projected.taskParams.records[0].attachment, '');
  assert.equal(projected.taskParams.taskResults, undefined);
  assert.deepEqual(projected.taskParams.operators, [
    { key: 'car', label: 'Car' },
  ]);
  assert.deepEqual(projected.algorithms, [{ id: 1, name: 'SAM' }]);
  assert.ok(JSON.stringify(projected).length < 512);
});

test('mergeConfigInput preserves giant untouched records and taskResults by reference', () => {
  const heavyAttachment = Array.from({ length: 500 }, (_, i) => ({
    url: `local://batch/frame-${i}.pcd`,
  }));
  const heavyResults = [{ annotations: [{ id: 'keep-me' }], notes: [], issues: [] }];
  const record0 = {
    attachmentType: 'POINTCLOUD_SEQUENCE',
    attachment: heavyAttachment,
  };
  const record1 = {
    attachmentType: 'IMAGE',
    attachment: 'local://batch/img.png',
  };
  const singleInput = {
    taskParams: {
      type: 'multiple',
      operators: [{ key: 'old', label: 'Old' }],
      records: [record0],
      taskResults: heavyResults,
    },
  } as unknown as PublicAnnotationInput;

  const updatedOps = mergeConfigInput(singleInput, 0, 'operators', {
    taskParams: {
      type: 'multiple',
      operators: [{ key: 'new', label: 'New' }],
      records: [{ attachmentType: 'POINTCLOUD_SEQUENCE', attachment: '' }],
    },
  } as unknown as PublicAnnotationInput);

  assert.equal(updatedOps.taskParams.type, 'multiple');
  assert.deepEqual(updatedOps.taskParams.operators, [{ key: 'new', label: 'New' }]);
  assert.equal(updatedOps.taskParams.records[0], record0);
  assert.equal(updatedOps.taskParams.taskResults, heavyResults);

  const updatedAlgo = mergeConfigInput(updatedOps, 0, 'algorithms', {
    algorithms: [{ id: 9, name: 'Detector' }],
    taskParams: { type: 'multiple', operators: [], records: [] },
  } as unknown as PublicAnnotationInput);
  assert.equal(updatedAlgo.taskParams, updatedOps.taskParams);
  assert.deepEqual(updatedAlgo.algorithms, [{ id: 9, name: 'Detector' }]);

  const multiInput = {
    taskParams: {
      type: 'multiple',
      operators: [{ key: 'default', label: 'Default' }],
      records: [record0, record1],
      taskResults: heavyResults,
    },
  } as unknown as PublicAnnotationInput;
  const updatedSecond = mergeConfigInput(multiInput, 1, 'operators', {
    taskParams: {
      type: 'multiple',
      operators: [{ key: 'second', label: 'Second' }],
      records: [{ attachmentType: 'IMAGE', attachment: '' }],
    },
  } as unknown as PublicAnnotationInput);
  assert.equal(updatedSecond.taskParams.type, 'multiple');
  assert.equal(updatedSecond.taskParams.records[0], record0);
  assert.deepEqual(
    updatedSecond.taskParams.records[1].metadata?.preprocessedData?.operators,
    [{ key: 'second', label: 'Second' }],
  );
  assert.equal(updatedSecond.taskParams.taskResults, heavyResults);

  const includeInput = {
    taskParams: {
      type: 'include',
      value: {
        record: record0,
        operators: [{ key: 'old', label: 'Old' }],
      },
    },
    taskResult: heavyResults[0],
  } as unknown as PublicAnnotationInput;
  const updatedInclude = mergeConfigInput(includeInput, 0, 'operators', {
    taskParams: {
      type: 'multiple',
      operators: [{ key: 'inc', label: 'Inc' }],
      records: [],
    },
  } as unknown as PublicAnnotationInput);
  assert.equal(updatedInclude.taskParams.type, 'include');
  assert.deepEqual(updatedInclude.taskParams.value.operators, [
    { key: 'inc', label: 'Inc' },
  ]);
  assert.equal(updatedInclude.taskParams.value.record, record0);
  assert.equal(updatedInclude.taskResult, heavyResults[0]);
});

test('encodeFrameInput round-trips large annotation payloads via ArrayBuffer', () => {
  const annotations = Array.from({ length: 10000 }, (_, i) => ({
    id: `box-${i}`,
    center: [i * 0.1, i * 0.2, i * 0.3],
  }));
  const payload = {
    view: 'annotation',
    index: 0,
    taskId: 'large-task',
    language: 'zh-CN',
    input: {
      taskParams: {
        type: 'multiple',
        operators: [],
        records: [{ attachmentType: 'POINTCLOUD', attachment: 'local://id/a.pcd' }],
        taskResults: [{ annotations, notes: [], issues: [] }],
      },
    },
  } as unknown as FrameInput;

  const buffer = encodeFrameInput(payload);
  assert.ok(buffer instanceof ArrayBuffer);
  assert.ok(buffer.byteLength > 100_000);
  const decoded = JSON.parse(new TextDecoder().decode(buffer)) as FrameInput;
  assert.equal(decoded.taskId, 'large-task');
  assert.equal(decoded.language, 'zh-CN');
  assert.equal(decoded.input.taskParams.type, 'multiple');
  assert.equal(
    decoded.input.taskParams.taskResults?.[0]?.annotations.length,
    10000,
  );
});

test('createResourceMatcher indexes references once and matches accurately across large inputs', () => {
  const input = {
    taskParams: {
      type: 'multiple',
      operators: [],
      records: [
        {
          attachmentType: 'POINTCLOUD_SEQUENCE',
          attachment: Array.from({ length: 200 }, (_, i) => ({
            url: `oss://bucket/scene/frames/${i}.pcd`,
            matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
          })),
        },
      ],
    },
    extraDataList: [{ segmentationDataUrl: 'local://seg-1/0.sdbf' }],
  } as unknown as PublicAnnotationInput;

  const match = createResourceMatcher(input);
  assert.equal(match('oss://bucket/scene/frames/0.pcd'), true);
  assert.equal(match('oss://bucket/scene/frames/calib.json'), true);
  assert.equal(match('local://seg-1/1.sdbf'), true);
  assert.equal(match('oss://bucket/scene/frames/%2e%2e/secret.json'), false);
  assert.equal(match('local://other/0.sdbf'), false);
  assert.equal(match('https://bucket/scene/frames/0.pcd'), false);
});
