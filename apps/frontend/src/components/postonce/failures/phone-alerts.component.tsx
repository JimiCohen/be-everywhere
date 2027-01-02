'use client';

import React, { FC, useCallback, useEffect, useState } from 'react';
import useSWR from 'swr';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { Button } from '@gitroom/react/form/button';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';

const SW_PATH = '/postonce-sw.js';

const usePushSettings = () => {
  const fetch = useFetch();
  return useSWR<{ publicKey: string | null; devices: number }>('/postonce/push', async (url: string) => {
    const res = await fetch(url);
    if (!res.ok) throw new Error('Failed to load alert settings');
    return res.json();
  });
};

const toKey = (base64: string) => {
  const padded = (base64 + '='.repeat((4 - (base64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
};

/** Turns on web push alerts for this browser or phone (AR-2.8). Hidden when the server has no VAPID keys. */
export const PhoneAlertsComponent: FC = () => {
  const fetch = useFetch();
  const toaster = useToaster();
  const { data, mutate } = usePushSettings();
  const [supported, setSupported] = useState(false);
  const [subscribed, setSubscribed] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) return;
    navigator.serviceWorker
      .getRegistration(SW_PATH)
      .then((reg) => reg?.pushManager.getSubscription())
      .then((sub) => {
        setSupported(true);
        setSubscribed(!!sub);
      })
      .catch(() => setSupported(true));
  }, []);

  const turnOn = useCallback(async () => {
    if (!data?.publicKey) return;
    setBusy(true);
    try {
      if ((await Notification.requestPermission()) !== 'granted') {
        toaster.show('Alerts are blocked in this browser. Allow notifications for this site, then try again.', 'warning');
        return;
      }
      const reg = await navigator.serviceWorker.register(SW_PATH);
      await navigator.serviceWorker.ready;
      const sub =
        (await reg.pushManager.getSubscription()) ??
        (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toKey(data.publicKey) }));
      const res = await fetch('/postonce/push/subscribe', { method: 'POST', body: JSON.stringify(sub.toJSON()) });
      if (!res.ok) {
        await sub.unsubscribe();
        toaster.show(`This browser cannot receive ${BRAND.name} alerts.`, 'warning');
        return;
      }
      setSubscribed(true);
      toaster.show('Alerts are on for this device.', 'success');
    } catch {
      toaster.show('Could not turn on alerts on this device.', 'warning');
    } finally {
      setBusy(false);
      await mutate();
    }
  }, [data, fetch, toaster, mutate]);

  const turnOff = useCallback(async () => {
    setBusy(true);
    try {
      const sub = await (await navigator.serviceWorker.getRegistration(SW_PATH))?.pushManager.getSubscription();
      if (sub) {
        await fetch('/postonce/push/unsubscribe', { method: 'POST', body: JSON.stringify({ endpoint: sub.endpoint }) });
        await sub.unsubscribe();
      }
      setSubscribed(false);
      toaster.show('Alerts are off for this device.', 'success');
    } finally {
      setBusy(false);
      await mutate();
    }
  }, [fetch, toaster, mutate]);

  if (!supported || !data?.publicKey) return null;
  return subscribed ? (
    <Button secondary className="border border-textItemBlur" loading={busy} onClick={turnOff}>
      Turn off alerts on this device
    </Button>
  ) : (
    <Button loading={busy} onClick={turnOn}>
      Turn on alerts on this device
    </Button>
  );
};
