import { createContext } from 'react';
import type { MessageImage } from '../shared/events';
import type { SessionsBridge } from '../shared/sessions';
import { pngOf } from './image-input';

// The bridge handles copying and saving. The page can also open a file linked from a message.
export interface TimelineActions {
  copyText(text: string): void;
  imageMenu: (image: MessageImage) => void;
  openFileLink?: (href: string) => void;
}

export const TimelineActionsContext = createContext<TimelineActions>({
  copyText: () => undefined,
  imageMenu: () => undefined,
});

export function timelineActions(bridge: SessionsBridge): TimelineActions {
  return {
    copyText: (text) => {
      bridge.copyText(text).catch(report);
    },
    imageMenu: (image) => {
      bridge
        .imageMenu()
        .then(async (action) => {
          if (action === 'copy') await bridge.copyImage(await pngOf(image));
          else if (action === 'save') await bridge.saveImage(image);
        })
        .catch(report);
    },
  };
}

function report(error: unknown): void {
  console.error('The timeline could not do that:', error);
}
