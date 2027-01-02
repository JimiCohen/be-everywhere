'use client';

import React, { FC, useCallback, useEffect, useState } from 'react';
import useSWR from 'swr';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { Button } from '@gitroom/react/form/button';
import { LoadingComponent } from '@gitroom/frontend/components/layout/loading';
import type { ScheduleChannelItem } from '../schedule/schedule';

interface VoiceProfile {
  rules: { bannedChars: { char: string; name: string }[]; bannedPhrases: { phrase: string; replacement?: string }[] };
  tone: string[];
  examples: string[];
}

interface HandleEntry {
  id: string;
  label: string;
  platform: string;
  handle: string;
}

const inputClass = 'bg-newBgColorInner h-[38px] px-[12px] outline-none border-newTableBorder border rounded-[8px] text-textColor';
const areaClass = 'bg-newBgColorInner min-h-[90px] p-[12px] outline-none border-newTableBorder border rounded-[8px] text-textColor';
const box = 'flex flex-col gap-[10px] bg-newBgColorInner border border-newTableBorder rounded-[8px] p-[16px]';

const useVoice = () => {
  const fetch = useFetch();
  return useSWR<VoiceProfile>('/postonce/voice', async (url: string) => {
    const res = await fetch(url);
    if (!res.ok) throw new Error('Failed to load the voice profile');
    return res.json();
  });
};

const useHandles = () => {
  const fetch = useFetch();
  return useSWR<HandleEntry[]>('/postonce/voice/handles', async (url: string) => {
    const res = await fetch(url);
    if (!res.ok) throw new Error('Failed to load the handle map');
    return res.json();
  });
};

const usePlatforms = () => {
  const fetch = useFetch();
  return useSWR<ScheduleChannelItem[]>('/postonce/schedule/channels', async (url: string) => {
    const res = await fetch(url);
    if (!res.ok) throw new Error('Failed to load channels');
    return res.json();
  });
};

const lines = (text: string) => text.split('\n');

/** The workspace voice (AR-8.1): rules checked in code, tone and examples given to every generation. */
const VoiceForm: FC<{ initial: VoiceProfile; onSaved: () => void }> = ({ initial, onSaved }) => {
  const fetch = useFetch();
  const toaster = useToaster();
  const [voice, setVoice] = useState(initial);
  const [saving, setSaving] = useState(false);
  useEffect(() => setVoice(initial), [initial]);

  const save = useCallback(async () => {
    setSaving(true);
    try {
      const res = await fetch('/postonce/voice', { method: 'PUT', body: JSON.stringify(voice) });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        toaster.show(body?.message ? String(body.message) : 'The voice was not saved. Check the fields and try again.', 'warning');
        return;
      }
      toaster.show('Saved. New versions use this voice.', 'success');
      onSaved();
    } finally {
      setSaving(false);
    }
  }, [fetch, voice, toaster, onSaved]);

  const rules = voice.rules;
  const setRules = (r: Partial<VoiceProfile['rules']>) => setVoice({ ...voice, rules: { ...rules, ...r } });

  return (
    <div className={box}>
      <div className="text-[16px] font-[600]">Your voice</div>
      <label className="flex flex-col gap-[6px] text-[14px]">
        How you sound, one note per line
        <textarea className={areaClass} value={voice.tone.join('\n')} onChange={(e) => setVoice({ ...voice, tone: lines(e.target.value) })} />
      </label>

      <div className="flex flex-col gap-[6px] text-[14px]">
        Characters never to use
        {rules.bannedChars.map((c, n) => (
          <div key={n} className="flex gap-[8px]">
            <input
              className={`${inputClass} w-[70px]`}
              value={c.char}
              aria-label="Character"
              onChange={(e) => setRules({ bannedChars: rules.bannedChars.map((x, i) => (i === n ? { ...x, char: e.target.value } : x)) })}
            />
            <input
              className={inputClass}
              value={c.name}
              placeholder="Its name, like em dash"
              onChange={(e) => setRules({ bannedChars: rules.bannedChars.map((x, i) => (i === n ? { ...x, name: e.target.value } : x)) })}
            />
            <Button secondary className="border border-textItemBlur !h-[38px]" onClick={() => setRules({ bannedChars: rules.bannedChars.filter((_, i) => i !== n) })}>
              Remove
            </Button>
          </div>
        ))}
        <div>
          <Button secondary className="border border-textItemBlur !h-[34px] text-[13px]" onClick={() => setRules({ bannedChars: [...rules.bannedChars, { char: '', name: '' }] })}>
            Add a character
          </Button>
        </div>
      </div>

      <div className="flex flex-col gap-[6px] text-[14px]">
        Words to avoid, and what to say instead
        {rules.bannedPhrases.map((p, n) => (
          <div key={n} className="flex gap-[8px]">
            <input
              className={inputClass}
              value={p.phrase}
              placeholder="Never say"
              onChange={(e) => setRules({ bannedPhrases: rules.bannedPhrases.map((x, i) => (i === n ? { ...x, phrase: e.target.value } : x)) })}
            />
            <input
              className={inputClass}
              value={p.replacement ?? ''}
              placeholder="Say instead (optional)"
              onChange={(e) => setRules({ bannedPhrases: rules.bannedPhrases.map((x, i) => (i === n ? { ...x, replacement: e.target.value } : x)) })}
            />
            <Button secondary className="border border-textItemBlur !h-[38px]" onClick={() => setRules({ bannedPhrases: rules.bannedPhrases.filter((_, i) => i !== n) })}>
              Remove
            </Button>
          </div>
        ))}
        <div>
          <Button secondary className="border border-textItemBlur !h-[34px] text-[13px]" onClick={() => setRules({ bannedPhrases: [...rules.bannedPhrases, { phrase: '', replacement: '' }] })}>
            Add a word or phrase
          </Button>
        </div>
      </div>

      <div className="flex flex-col gap-[6px] text-[14px]">
        Your own past posts, as style examples (never used as facts)
        {voice.examples.map((ex, n) => (
          <div key={n} className="flex gap-[8px] items-start">
            <textarea
              className={`${areaClass} flex-1`}
              value={ex}
              onChange={(e) => setVoice({ ...voice, examples: voice.examples.map((x, i) => (i === n ? e.target.value : x)) })}
            />
            <Button secondary className="border border-textItemBlur !h-[38px]" onClick={() => setVoice({ ...voice, examples: voice.examples.filter((_, i) => i !== n) })}>
              Remove
            </Button>
          </div>
        ))}
        <div>
          <Button secondary className="border border-textItemBlur !h-[34px] text-[13px]" onClick={() => setVoice({ ...voice, examples: [...voice.examples, ''] })}>
            Add an example post
          </Button>
        </div>
      </div>

      <div>
        <Button loading={saving} disabled={saving} onClick={save}>
          Save voice
        </Button>
      </div>
    </div>
  );
};

/** Who is who on each platform (ALL-3): a handle is only used on the platform it is mapped for. */
const HandleMap: FC = () => {
  const fetch = useFetch();
  const toaster = useToaster();
  const handles = useHandles();
  const channels = usePlatforms();
  const platforms = [...new Map((channels.data ?? []).map((c) => [c.platform, c.platformName])).entries()];
  const [entry, setEntry] = useState({ label: '', platform: '', handle: '' });

  const add = useCallback(async () => {
    const res = await fetch('/postonce/voice/handles', { method: 'POST', body: JSON.stringify(entry) });
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      toaster.show(body?.message ? String(body.message) : 'The handle was not saved.', 'warning');
      return;
    }
    setEntry({ ...entry, handle: '' });
    await handles.mutate();
  }, [fetch, entry, toaster, handles]);

  const remove = useCallback(
    async (id: string) => {
      const res = await fetch(`/postonce/voice/handles/${id}`, { method: 'DELETE' });
      if (!res.ok) toaster.show('The handle was not removed. Try again.', 'warning');
      await handles.mutate();
    },
    [fetch, toaster, handles]
  );

  return (
    <div className={box}>
      <div className="flex flex-col">
        <div className="text-[16px] font-[600]">Handles</div>
        <div className="text-[13px] opacity-70">
          Tell us who someone is on each platform. When your post names them, each version tags them with that platform&apos;s handle. Once you add any, a handle not listed for a platform is not used there.
        </div>
      </div>
      {handles.isLoading ? (
        <LoadingComponent />
      ) : handles.error ? (
        <div className="text-red-700 dark:text-red-400">Could not load your handles. Refresh the page to try again.</div>
      ) : !handles.data?.length ? (
        <div className="text-[13px] opacity-70">No handles yet.</div>
      ) : (
        handles.data.map((h) => (
          <div key={h.id} className="flex flex-wrap items-center gap-[10px] text-[14px] border-b border-newTableBorder py-[6px]">
            <span className="font-[600]">{h.label}</span>
            <span className="opacity-70">{platforms.find(([p]) => p === h.platform)?.[1] ?? h.platform}</span>
            <span>@{h.handle}</span>
            <Button secondary className="border border-textItemBlur !h-[30px] text-[12px] ms-auto" onClick={() => remove(h.id)}>
              Remove
            </Button>
          </div>
        ))
      )}
      <div className="flex flex-wrap gap-[8px] items-end">
        <input className={inputClass} placeholder="Name in your posts, like Tim" value={entry.label} onChange={(e) => setEntry({ ...entry, label: e.target.value })} />
        <select className={inputClass} value={entry.platform} onChange={(e) => setEntry({ ...entry, platform: e.target.value })}>
          <option value="">Platform</option>
          {platforms.map(([p, name]) => (
            <option key={p} value={p}>
              {name}
            </option>
          ))}
        </select>
        <input className={inputClass} placeholder="@handle" value={entry.handle} onChange={(e) => setEntry({ ...entry, handle: e.target.value })} />
        <Button disabled={!entry.label.trim() || !entry.platform || !entry.handle.trim()} onClick={add}>
          Add
        </Button>
      </div>
    </div>
  );
};

export const VoiceSettingsComponent: FC = () => {
  const voice = useVoice();
  return (
    <div className="flex flex-col gap-[16px] text-textColor max-w-[900px]">
      <div className="text-[20px] font-[600]">Your voice and handles</div>
      {voice.isLoading ? (
        <LoadingComponent />
      ) : voice.error || !voice.data ? (
        <div className="text-red-700 dark:text-red-400">Could not load your voice. Refresh the page to try again.</div>
      ) : (
        <VoiceForm initial={voice.data} onSaved={() => voice.mutate()} />
      )}
      <HandleMap />
    </div>
  );
};
