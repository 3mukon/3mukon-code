// The capacity advertised by the installed Codex catalog before the thread reports its own window.
export interface ModelWindow {
  size: number;
  maximum?: number;
  percent: number;
}

export function modelWindows(value: unknown): Map<string, ModelWindow> {
  const windows = new Map<string, ModelWindow>();
  if (!value || typeof value !== 'object' || !('models' in value) || !Array.isArray(value.models))
    return windows;
  for (const entry of value.models as unknown[]) {
    if (!entry || typeof entry !== 'object') continue;
    const model = entry as Record<string, unknown>;
    const size = positiveInteger(model.context_window);
    const percent = positiveInteger(model.effective_context_window_percent);
    if (
      typeof model.slug !== 'string' ||
      size === undefined ||
      percent === undefined ||
      percent > 100
    )
      continue;
    const maximum = positiveInteger(model.max_context_window);
    windows.set(model.slug, { size, percent, ...(maximum === undefined ? {} : { maximum }) });
  }
  return windows;
}

export function positiveInteger(value: unknown): number | undefined {
  const n = typeof value === 'bigint' ? Number(value) : value;
  return typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

export function effectiveWindow(window: ModelWindow, configured?: number): number {
  const size =
    configured === undefined ? window.size : Math.min(configured, window.maximum ?? configured);
  return Math.floor((size * window.percent) / 100);
}
