// Disconnecting a channel takes access back (D-158): the platform is asked to
// revoke the token where it offers that, and the stored secrets are wiped in
// the same write that marks the channel deleted. A revoke that fails never
// keeps the secrets here; the user is told to remove the app at the platform.

type StoredChannel = {
  id: string;
  token: string;
  refreshToken?: string | null;
  customInstanceDetails?: string | null;
};

type RevokingProvider<T extends StoredChannel> = {
  name: string;
  revokeAccess?: (channel: T) => Promise<void>;
  removeAccessHint?: string;
};

export const DISCONNECT_NOTES = {
  notRevoked: (platform: string, hint?: string) =>
    `Disconnected here. ${
      hint || `Also remove the app in your ${platform} settings.`
    }`,
  sharedLogin: (platform: string) =>
    `Disconnected here. Another channel uses the same ${platform} login, so its access was left in place.`,
};

export type DisconnectResult = {
  id: string;
  platformAccess: 'revoked' | 'not_revoked';
  note?: string;
};

export const disconnectChannel = async <T extends StoredChannel>(deps: {
  channel: T | null;
  // the same login is another live channel: revoking would cut that one off
  sharedLogin?: boolean;
  provider: RevokingProvider<T> | undefined;
  wipe: () => Promise<{ id: string }>;
  log: (message: string) => void;
}): Promise<DisconnectResult> => {
  const { channel } = deps;
  let revoked = false;

  if (channel?.token && deps.provider?.revokeAccess && !deps.sharedLogin) {
    try {
      await deps.provider.revokeAccess(channel);
      revoked = true;
    } catch {
      // The error text can carry the token, so only the channel is named.
      deps.log(
        `${deps.provider.name} did not revoke access for channel ${channel.id}; it was wiped here`
      );
    }
  }

  const { id } = await deps.wipe();
  return revoked
    ? { id, platformAccess: 'revoked' }
    : {
        id,
        platformAccess: 'not_revoked',
        note: deps.sharedLogin
          ? DISCONNECT_NOTES.sharedLogin(deps.provider?.name || 'platform')
          : DISCONNECT_NOTES.notRevoked(
              deps.provider?.name || 'platform',
              deps.provider?.removeAccessHint
            ),
      };
};

// Channels disconnected before D-158 still hold credentials. Counts them and
// changes nothing unless told to apply.
export const wipeDisconnected = async (deps: {
  apply: boolean;
  count: () => Promise<number>;
  wipe: () => Promise<{ count: number }>;
  print: (line: string) => void;
}) => {
  deps.print(
    `Disconnected channels still holding credentials: ${await deps.count()}`
  );
  if (!deps.apply) {
    deps.print('Dry run: nothing was changed. Add --apply to wipe them.');
    return;
  }
  deps.print(`Wiped: ${(await deps.wipe()).count}`);
};
