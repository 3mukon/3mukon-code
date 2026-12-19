import { memo, useContext, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Markdown as RenderedMarkdown } from '../../ui/renderer/markdown';
import type { MessageImage } from '../shared/events';
import { Thumbnail } from './images';
import { isShellBlock, ShellBlock } from './shell-block';
import { TimelineActionsContext } from './timeline-actions';

// An image the message carries in a data URL.
const dataImage = /^data:(image\/[\w.+-]+);base64,([A-Za-z0-9+/]+={0,2})$/;

function MarkdownImage({ image, alt }: { image: MessageImage; alt: string }) {
  const { t } = useTranslation();
  return (
    <Thumbnail image={image} label={alt === '' ? t('sessions.image.alt', { index: 1 }) : alt} />
  );
}

// Leave images the message does not carry to the renderer's ordinary link handling.
function messageImage(src: string, alt: string, linked: boolean) {
  const [, mediaType, data] = dataImage.exec(src) ?? [];
  if (mediaType === undefined || data === undefined) return undefined;
  if (linked)
    return (
      <img src={src} alt={alt} draggable={false} className="max-h-64 max-w-full object-contain" />
    );
  return <MarkdownImage image={{ mediaType, data }} alt={alt} />;
}

// A shell block with Run and Run in Terminal Panel beside it (ADR-0046); any other block as it is.
const runnableBlock = (block: { code: string; language: string | undefined }, drawn: ReactNode) =>
  isShellBlock(block.language) ? <ShellBlock code={block.code} drawn={drawn} /> : drawn;

// A message as Markdown, with the ui module's renderer (ADR-0010, ADR-0018), in the activity's small
// monospaced type; the images it carries show as thumbnails. It is text from the agent or the user.
// The agent's own messages are runnable: their shell blocks offer to run.
export const Markdown = memo(function Markdown({
  text,
  runnable = false,
}: {
  text: string;
  runnable?: boolean;
}) {
  const { openFileLink } = useContext(TimelineActionsContext);
  return (
    <RenderedMarkdown
      text={text}
      image={messageImage}
      {...(openFileLink === undefined ? {} : { onLink: openFileLink })}
      {...(runnable ? { codeBlock: runnableBlock } : {})}
    />
  );
});
