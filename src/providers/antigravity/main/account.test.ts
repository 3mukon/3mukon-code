import { expect, it } from 'vitest';
import { quotaArgs, quotaWindows } from './account';

it('selects the built-in quota command for the installed CLI version', () => {
  expect(quotaArgs('1.5.18')).toEqual(['-p', '/usage', '--output-format', 'json']);
  expect(quotaArgs('1.5.22')).toEqual(['usage', '--json']);
});

it('reads the quota of each model group, including full, exhausted and counted windows', () => {
  const reset = '2026-12-18T13:46:35Z';
  const groups = [
    {
      name: 'Gemini Models',
      buckets: [{ window: 'weekly', id: 'gemini-pool', remaining_fraction: 0, reset_time: reset }],
    },
    {
      name: 'Claude and GPT models',
      buckets: [
        { id: '3p-weekly', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' },
        { id: '3p-5h', remaining_amount: 9 },
      ],
    },
    { name: 'Other', buckets: [{ id: 'other-5h' }] },
  ];
  expect(quotaWindows({ status: 'SUCCESS', command: { data: { groups } } }, '1.5.29')).toEqual([
    { model: 'Gemini Models', span: 'week', used: 100, resetsAt: Date.parse(reset) },
    { model: 'Claude and GPT models', span: 'week', used: 0, resetsAt: null },
    { model: 'Claude and GPT models', span: 'five-hour', remaining: 9, used: null, resetsAt: null },
    { model: 'Other', span: 'five-hour', used: null, resetsAt: null },
  ]);
  expect(quotaWindows({ status: 'ERROR', command: { data: { groups } } }, '1.5.29')).toEqual([]);
  expect(quotaWindows({ usage: { input_tokens: 200 } }, '1.5.29')).toEqual([]);
});

it('keeps independent readings when one field of a quota bucket is invalid', () => {
  const reset = '2026-12-18T13:46:35Z';
  const buckets = [
    { window: '5h', remaining_fraction: 1.2, reset_time: reset },
    { window: 'weekly', remaining_fraction: 'bad', remaining_amount: 8 },
    { window: 'daily', remaining_fraction: 0.25, remaining_amount: -1, reset_time: 123 },
    { window: 'unknown', remaining_amount: 1 },
  ];
  const groups = [{ name: 'Gemini', buckets }];
  expect(quotaWindows({ status: 'SUCCESS', command: { data: { groups } } }, '1.5.29')).toEqual([
    { model: 'Gemini', span: 'five-hour', used: null, resetsAt: Date.parse(reset) },
    { model: 'Gemini', span: 'week', used: null, remaining: 8, resetsAt: null },
    { model: 'Gemini', span: 'day', used: 75, resetsAt: null },
  ]);
});

it('keeps a missing balance unknown on releases that printed it as zero', () => {
  const groups = [{ name: 'Gemini', buckets: [{ id: 'gemini-5h', remaining_amount: 0 }] }];
  const answer = { status: 'SUCCESS', command: { data: { groups } } };
  expect(quotaWindows(answer, '1.5.27')[0]).not.toHaveProperty('remaining');
  expect(quotaWindows(answer, '1.5.28')[0]).toHaveProperty('remaining', 0);
});
