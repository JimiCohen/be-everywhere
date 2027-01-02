'use client';

import React, { ChangeEvent, FC, useCallback, useState } from 'react';
import { clsx } from 'clsx';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { Button } from '@gitroom/react/form/button';
import { browserTimeZone, exampleTable, type ScheduleChannelItem, type TableRow } from './schedule';

type Table = { name: string; csv: string; timeZone: string; problems: string[]; rows: TableRow[] };

/** Many posts from a table: every row is shown with what is wrong with it, then the good ones are saved as drafts (D-226). */
export const TableImport: FC<{ channels: ScheduleChannelItem[]; onSaved: () => Promise<unknown> }> = ({ channels, onSaved }) => {
  const fetch = useFetch();
  const toaster = useToaster();
  const [timeZone, setTimeZone] = useState(browserTimeZone);
  const [table, setTable] = useState<Table | null>(null);
  const [busy, setBusy] = useState(false);

  const choose = useCallback(
    async (e: ChangeEvent<HTMLInputElement>) => {
      const input = e.target;
      const file = input.files?.[0];
      if (!file) return;
      setBusy(true);
      setTable(null);
      try {
        const csv = await file.text();
        const res = await fetch('/postonce/drafts/table/check', { method: 'POST', body: JSON.stringify({ csv, timeZone }) });
        if (!res.ok) {
          toaster.show('This file could not be read. It must be a table saved as CSV, up to 200 posts.', 'warning');
          return;
        }
        setTable({ name: file.name, csv, timeZone, ...(await res.json()) });
      } finally {
        setBusy(false);
        // the same file can be chosen again after it was corrected
        input.value = '';
      }
    },
    [fetch, toaster, timeZone]
  );

  const good = table?.rows.filter((r) => !r.errors.length) ?? [];
  const bad = (table?.rows.length ?? 0) - good.length;

  const save = useCallback(async () => {
    if (!table) return;
    setBusy(true);
    try {
      const res = await fetch('/postonce/drafts/table', { method: 'POST', body: JSON.stringify({ csv: table.csv, timeZone: table.timeZone, rows: good.map((r) => r.row) }) });
      const body = await res.json().catch(() => null);
      if (res.ok) {
        toaster.show(`${body.saved} saved as drafts. None is scheduled yet.`, 'success');
        setTable(null);
        await onSaved();
        return;
      }
      if (body?.rows) setTable({ ...table, problems: body.problems, rows: body.rows });
      toaster.show(typeof body?.message === 'string' ? body.message : 'Nothing was saved. Try again.', 'warning');
    } finally {
      setBusy(false);
    }
  }, [fetch, toaster, table, good, onSaved]);

  return (
    <div className="flex flex-col gap-[8px]">
      <div className="text-[16px] font-[600]">Many posts from a table</div>
      <div className="text-[13px] opacity-80">
        A table saved as CSV with the columns date, time, channel and text. You see every row before anything is saved, and the good ones become drafts. Text only.{' '}
        <a className="underline" download="posts.csv" href={`data:text/csv;charset=utf-8,${encodeURIComponent(exampleTable(channels))}`}>
          Get an example table
        </a>
      </div>
      <div className="flex flex-wrap items-end gap-[12px]">
        <label className="flex flex-col gap-[6px] text-[14px]">
          Time zone of the table
          <input
            className="bg-newBgColorInner h-[42px] px-[16px] outline-none border-newTableBorder border rounded-[8px] text-textColor"
            value={timeZone}
            onChange={(e) => {
              setTimeZone(e.target.value);
              setTable(null);
            }}
          />
        </label>
        <label
          className={clsx(
            'relative flex items-center h-[42px] px-[16px] border border-textItemBlur rounded-[8px] text-[14px] focus-within:outline focus-within:outline-2',
            busy ? 'opacity-50' : 'cursor-pointer'
          )}
        >
          Choose a file
          <input type="file" accept=".csv,text/csv" disabled={busy} className="absolute inset-0 opacity-0 w-full cursor-pointer" onChange={choose} />
        </label>
      </div>
      {table ? (
        <div className="flex flex-col gap-[8px] border border-newTableBorder rounded-[8px] p-[12px]">
          <div className="text-[14px] font-[600] break-words">
            {table.name}: {good.length} good, {bad} with an error. Nothing is saved yet.
          </div>
          {table.problems.map((p, n) => (
            <div key={n} className="text-[13px] text-yellow-800 dark:text-yellow-400">
              {p}
            </div>
          ))}
          <div className="flex flex-col max-h-[420px] overflow-y-auto">
            {table.rows.map((r) => (
              <div key={r.row} className="flex flex-col gap-[2px] border-b border-newTableBorder py-[8px] text-[13px]">
                <div className="flex flex-wrap justify-between gap-x-[10px]">
                  <span className="font-[600]">
                    Row {r.row} · {r.channels.join(', ') || 'no channel'}
                  </span>
                  <span className="opacity-80">{r.when}</span>
                </div>
                <div className="opacity-80 whitespace-pre-wrap break-words">{r.caption}</div>
                {r.errors.map((e, n) => (
                  <div key={n} className="text-red-700 dark:text-red-400">
                    {e}
                  </div>
                ))}
                {r.notes.map((e, n) => (
                  <div key={n} className="text-yellow-800 dark:text-yellow-400">
                    {e}
                  </div>
                ))}
              </div>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-[10px]">
            <Button disabled={!good.length || busy} loading={busy} onClick={save}>
              Save {good.length} as {good.length === 1 ? 'a draft' : 'drafts'}
            </Button>
            <Button secondary className="border border-textItemBlur" disabled={busy} onClick={() => setTable(null)}>
              Close
            </Button>
            {bad ? <span className="text-[13px] opacity-80">{bad === 1 ? 'The row with an error is' : `The ${bad} rows with an error are`} left out.</span> : null}
          </div>
        </div>
      ) : null}
    </div>
  );
};
