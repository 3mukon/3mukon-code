import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { addCover } from './cover';

interface ImageProps {
  src: string;
  label: string;
  title?: string;
  className: string;
  imageClassName: string;
  onMenu?: () => void;
  onError?: () => void;
}

// Keep the image's menu available in both views. A keyboard click has no pointer clicks. A title,
// such as what a double click does, sits on the picture, so that its tooltip shows beside the
// picture rather than below a button that fills a panel, and reaches VoiceOver as the button's
// description; without one, the label is the button's tooltip.
export function ZoomableImage({
  src,
  label,
  title,
  className,
  imageClassName,
  onMenu,
  onError,
}: ImageProps) {
  const [enlarged, setEnlarged] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!enlarged) return;
    dialog.current?.showModal();
    return addCover('window');
  }, [enlarged]);
  // The browser queues the close event. Clear the state with the gesture so Return
  // immediately after Escape can open the image again.
  const close = () => {
    dialog.current?.close();
    setEnlarged(false);
  };
  const menu = (event: MouseEvent) => {
    if (onMenu === undefined) return;
    event.preventDefault();
    onMenu();
  };
  return (
    <>
      <button
        type="button"
        aria-label={label}
        title={title === undefined ? label : undefined}
        aria-description={title}
        onClick={(event) => {
          if (event.detail === 0) setEnlarged(true);
        }}
        onDoubleClick={() => {
          setEnlarged(true);
        }}
        onContextMenu={menu}
        className={className}
      >
        <img
          src={src}
          alt=""
          title={title}
          draggable={false}
          className={imageClassName}
          onError={onError}
        />
      </button>
      {enlarged && (
        <dialog
          ref={dialog}
          aria-label={label}
          onContextMenu={menu}
          onCancel={(event) => {
            event.preventDefault();
            close();
          }}
          onClick={(event) => {
            if (event.target === event.currentTarget) close();
          }}
          className="m-auto max-h-none max-w-none bg-transparent p-0 outline-none backdrop:bg-scrim"
        >
          <img
            src={src}
            alt={label}
            draggable={false}
            onDoubleClick={close}
            className="block max-h-[92vh] max-w-[92vw] rounded-md object-contain"
          />
        </dialog>
      )}
    </>
  );
}
