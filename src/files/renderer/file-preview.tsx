import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ZoomableImage } from '../../ui/renderer/zoomable-image';
import {
  MAX_EDITABLE_BYTES,
  MAX_IMAGE_BYTES,
  type FileImage,
  type FileNotice,
  type OpenedFile,
} from '../shared/files';
import { formatOf } from './formats';
import { RenderedView } from './rendered-view';

const noticeKeys = {
  binary: 'files.notice.binary',
  'too-large': 'files.notice.tooLarge',
  'image-too-large': 'files.notice.imageTooLarge',
  'invalid-image': 'files.notice.invalidImage',
  missing: 'files.notice.missing',
  unreadable: 'files.notice.unreadable',
  outside: 'files.notice.outside',
} as const satisfies Record<FileNotice, string>;

// The snapshot has no editor, watcher or save action. Render a document without a bridge so
// even a local image referenced in it needs a separate user action.
export function FilePreview({
  file,
  path,
  onOpenFile,
  onImageMenu,
}: {
  file: OpenedFile;
  path: string;
  onOpenFile?: (path: string) => void;
  onImageMenu?: ((image: FileImage) => void) | undefined;
}) {
  const { t } = useTranslation();
  const [failed, setFailed] = useState<OpenedFile | null>(null);
  const name = path.split('/').at(-1) ?? path;
  if (file.kind === 'text') {
    const format = formatOf(path, file.text);
    return format === null ? (
      <pre className="h-full overflow-auto p-5 font-mono text-[12.5px] whitespace-pre-wrap [overflow-wrap:anywhere] text-ink select-text">
        {file.text}
      </pre>
    ) : (
      <RenderedView
        preview={format}
        path={path}
        format={format.format}
        text={file.text}
        onOpenFile={onOpenFile}
      />
    );
  }
  if (file.kind === 'image' && failed !== file) {
    return (
      <ZoomableImage
        src={`data:${file.image.mediaType};base64,${file.image.data}`}
        label={name}
        {...(onImageMenu === undefined
          ? {}
          : {
              onMenu: () => {
                onImageMenu(file.image);
              },
            })}
        title={t('files.preview.enlarge', { name })}
        className="grid size-full min-h-0 min-w-0 cursor-zoom-in place-items-center overflow-hidden p-4"
        imageClassName="min-h-0 max-h-full min-w-0 max-w-full object-contain"
        onError={() => {
          setFailed(file);
        }}
      />
    );
  }
  const notice = file.kind === 'notice' ? file.notice : 'invalid-image';
  const limit = notice === 'image-too-large' ? MAX_IMAGE_BYTES : MAX_EDITABLE_BYTES;
  return (
    <div className="grid place-items-center p-6">
      <p className="max-w-sm text-center text-[12.5px] text-muted [overflow-wrap:anywhere]">
        {t(noticeKeys[notice], { name, size: `${String(limit / 1024 / 1024)} MB` })}
      </p>
    </div>
  );
}
