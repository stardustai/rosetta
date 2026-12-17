import { useLanguage, getLanguage, t } from '../../i18n';
import {
  DownloadOutlined,
  PlayCircleOutlined,
  SettingOutlined,
} from '@ant-design/icons';
import { Alert, Button, Descriptions, Spin, Tree, message } from 'antd';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMemo, useState } from 'react';
import ExportTaskModal from '../../exports/ExportTaskModal';
import { formatSize } from '../../localData/files';
import { buildFileTree } from '../../localData/fileTree';
import { openSavedAnnotation } from '../../localData/openAnnotation';
import { dataKindLabels, kindFromRecord } from '../../localData/presets';
import { sessionRecords } from '../../localData/sessionInfo';
import { inputResults } from '../../localData/taskInput';
import TaskLayout from './TaskLayout';
import { TaskStatusTag } from './TaskStatus';
import { useLocalTask } from './useLocalTasks';

const RESULT_PREVIEW_MAX_BYTES = 200 * 1024;
const RESULT_PREVIEW_SLICE = 100 * 1024;

export default function TaskDetailPage() {
  useLanguage();
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const { task, loading, error } = useLocalTask(id);
  const [busy, setBusy] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const records = useMemo(
    () => (task ? sessionRecords(task.input) : []),
    [task],
  );
  const files = useMemo(() => buildFileTree(records), [records]);
  const result = useMemo(
    () => (task ? inputResults(task.input)[0] : undefined),
    [task],
  );
  const resultPreview = useMemo(() => {
    if (!result) return null;
    const compact = JSON.stringify(result);
    if (!compact) return null;
    if (compact.length <= RESULT_PREVIEW_MAX_BYTES) {
      return {
        text: JSON.stringify(result, null, 2),
        truncated: false,
        size: compact.length,
      };
    }
    return {
      text: `${compact.slice(0, RESULT_PREVIEW_SLICE)}\n…`,
      truncated: true,
      size: compact.length,
    };
  }, [result]);
  if (loading)
    return (
      <TaskLayout>
        <div className="task-loading flex items-center justify-center min-h-60 p-8">
          <Spin />
        </div>
      </TaskLayout>
    );
  if (!task)
    return (
      <TaskLayout>
        <Alert
          type="error"
          showIcon
          message={error || t('Task not found')}
          action={
            <Button onClick={() => navigate('/tasks')}>
              {t('Back to task list')}
            </Button>
          }
        />
      </TaskLayout>
    );
  const kind = kindFromRecord(records[0]);
  return (
    <TaskLayout
      task={task}
      section={params.get('view') === 'results' ? 'results' : 'overview'}
    >
      <div className="task-page-heading">
        <div>
          <h1>{task.name}</h1>
          <p>
            {task.description ||
              t(
                'This task contains one data item. Its annotation results are saved independently.',
              )}
          </p>
        </div>
        <div className="task-heading-actions flex items-center gap-2 flex-wrap">
          <Button
            icon={<SettingOutlined />}
            onClick={() => navigate(`/annotationTool?task=${task.id}`)}
          >
            {t('Configure annotation tools')}
          </Button>
          <Button
            icon={<DownloadOutlined />}
            onClick={() => setExportOpen(true)}
          >
            {t('Export')}
          </Button>
          <Button
            type="primary"
            icon={<PlayCircleOutlined />}
            loading={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await openSavedAnnotation(task.id, null);
              } catch (error) {
                message.error((error as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            {t('Open annotation workspace')}
          </Button>
        </div>
      </div>
      <div className="task-list-panel task-data-details">
        <Descriptions size="small" column={2}>
          <Descriptions.Item label={t('Status')}>
            <TaskStatusTag status={task.status} />
          </Descriptions.Item>
          <Descriptions.Item label={t('Data type')}>
            {kind ? dataKindLabels[kind] : records[0]?.attachmentType}
          </Descriptions.Item>
          <Descriptions.Item label={t('Attachment type')}>
            {records[0]?.attachmentType}
          </Descriptions.Item>
          <Descriptions.Item label={t('File count')}>
            {files.count}
          </Descriptions.Item>
          <Descriptions.Item label={t('Last submitted')}>
            {task.lastSavedAt
              ? new Date(task.lastSavedAt).toLocaleString(getLanguage())
              : t('Not submitted yet')}
          </Descriptions.Item>
        </Descriptions>
      </div>
      <div className="task-data-columns">
        <section className="task-list-panel task-data-details">
          <h2>{t('File list')}</h2>
          <Tree treeData={files.tree} defaultExpandAll selectable={false} />
        </section>
        <section className="task-list-panel task-data-details">
          <h2>{t('Annotation results')}</h2>
          {resultPreview ? (
            <>
              {resultPreview.truncated && (
                <Alert
                  type="info"
                  showIcon
                  className="mb-3"
                  message={t(
                    'Result JSON is large ({{v0}}). Showing a truncated preview; use Export to download the full JSON.',
                    { v0: formatSize(resultPreview.size) },
                  )}
                />
              )}
              <pre className="task-result-json max-h-120 overflow-auto whitespace-pre-wrap wrap-anywhere text-[12px] text-workspace-ink">
                {resultPreview.text}
              </pre>
            </>
          ) : (
            <p>
              {t(
                'No annotation results have been saved for this data. Submit them from the annotation workspace.',
              )}
            </p>
          )}
        </section>
      </div>
      {exportOpen && (
        <ExportTaskModal
          sessionId={task.id}
          onClose={() => setExportOpen(false)}
        />
      )}
    </TaskLayout>
  );
}
