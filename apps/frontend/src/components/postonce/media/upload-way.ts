type Provider = 'local' | 'cloudflare';

/**
 * D-212: a workspace with limits sends its files through our server, which measures them (D-208), also when
 * they end up in the bucket. Straight to the bucket is only for the owner's workspace, which has no limits.
 */
export const uploadWay = (storage: Provider, limited: boolean): Provider => (limited ? 'local' : storage);
