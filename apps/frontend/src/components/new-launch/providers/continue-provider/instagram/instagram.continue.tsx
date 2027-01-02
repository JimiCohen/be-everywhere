'use client';

import { withContinueProvider } from '../with-continue-provider';

interface InstagramItem {
  id: string;
  pageId: string;
  username: string;
  name: string;
  disabledReason?: 'not_granted';
  picture: {
    data: {
      url: string;
    };
  };
}

interface InstagramSelection {
  id: string;
  pageId: string;
}

export const InstagramContinue = withContinueProvider<
  InstagramItem,
  InstagramSelection
>({
  endpoint: 'pages',
  swrKey: 'load-instagram-pages',
  titleKey: 'select_instagram_account',
  titleDefault: 'Select Instagram Account:',
  titleMultipleKey: 'select_instagram_accounts',
  titleMultipleDefault: 'Select Instagram Account(s):',
  emptyStateMessages: [
    {
      key: 'instagram_no_professional_account',
      text: 'We found no Instagram account we can post to. Personal accounts do not work here.',
    },
    {
      key: 'instagram_make_professional',
      text: 'In the Instagram app, make your account a professional one (business or creator) and link it to a Facebook Page that you manage.',
    },
    {
      key: 'instagram_connect_again',
      text: 'Then connect Instagram again, and choose that Page and that account when Facebook asks.',
    },
  ],
  getDisabledMessage: (item) =>
    item.disabledReason === 'not_granted'
      ? {
          caption: {
            key: 'not_selectable_page_not_shared',
            text: 'Cannot be chosen: you did not share this Page with us',
          },
          tooltip: {
            key: 'you_did_not_share_this_page',
            text: 'You did not share this Page with us in the Facebook dialog.\nReconnect the channel, click Edit settings on the Facebook screen, choose to opt in to current Pages only, and tick this Page together with your other connected Pages.',
          },
        }
      : undefined,
  multiple: true,
  getItemId: (item) => item.id,
  getSelectionValue: (item) => ({ id: item.id, pageId: item.pageId }),
  transformSaveData: (selection) => selection,
  isSelected: (item, selection) => selection?.id === item.id,
  renderItem: (item) => (
    <>
      <div>
        <img
          className="w-full max-w-[156px]"
          src={item.picture.data.url}
          alt="profile"
        />
      </div>
      <div>{item.name}</div>
    </>
  ),
});
