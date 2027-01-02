'use client';

import { FC, useCallback, useState } from 'react';
import { useSettings } from '@gitroom/frontend/components/launches/helpers/use.values';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import {
  collaboratorNames,
  collaboratorProblem,
} from '@gitroom/nestjs-libraries/postonce/composer/collaborators';

// PostOnce (D-220): one line of text, as in Schedule. The tag box it replaces
// dropped a name without a word when Enter was not pressed, which a phone makes easy
export const InstagramCollaboratorsTags: FC<{
  name: string;
  label: string;
  max: number;
  onChange: (event: {
    target: {
      value: any[];
      name: string;
    };
  }) => void;
}> = (props) => {
  const { onChange, name, label, max } = props;
  const { getValues } = useSettings();
  const t = useT();
  const [typed, setTyped] = useState<string>(() =>
    (getValues()[name] || []).map((p: any) => `@${p.label}`).join(', ')
  );
  const names = collaboratorNames(typed);
  const problem =
    names.length > max
      ? `Instagram takes at most ${max} collaborators on a post. You named ${names.length}.`
      : names.map((p) => collaboratorProblem(p, '')).find(Boolean);

  const change = useCallback(
    (text: string) => {
      setTyped(text);
      onChange({
        target: {
          value: collaboratorNames(text).map((p) => ({ label: p })),
          name,
        },
      });
    },
    [onChange, name]
  );

  return (
    <label className="flex flex-col gap-[6px] text-[14px]">
      {label}
      <input
        className="bg-newBgColorInner h-[42px] px-[16px] outline-none border-newTableBorder border rounded-[8px] text-textColor placeholder-textItemBlur"
        name={name}
        placeholder="@name, @another"
        autoCapitalize="none"
        autoComplete="off"
        spellCheck={false}
        value={typed}
        onChange={(e) => change(e.target.value)}
      />
      {problem ? (
        <div className="text-red-700 dark:text-red-400">{problem}</div>
      ) : (
        !!names.length && (
          <div>
            {t('will_be_invited', 'Will be invited:')}{' '}
            {names.map((p) => `@${p}`).join(', ')}
          </div>
        )
      )}
      <div className="text-[13px] text-textItemBlur">
        {t(
          'instagram_collaborators_hint',
          'Each person gets an invitation from Instagram, and the post shows on their profile after they accept. If Instagram does not accept a name, nothing is posted and we tell you.'
        )}
      </div>
    </label>
  );
};
