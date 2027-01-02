import * as zlib from 'zlib';
import { HttpException } from '@nestjs/common';
import { readFileSync } from 'fs';
import { createServer } from 'http';
import type { AddressInfo } from 'net';
import { join } from 'path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { FakeInstagram, IG_ID } from './adapters/testing/fake-instagram';

/**
 * A collaboration post made in the Calendar, from the check of the editor to the invitations: the real service and the
 * real provider, against the stand-in Instagram. Upstream files are loaded by name: they are outside the strict check.
 */
describe('D-220 an Instagram collaboration post from the Calendar', () => {
  let PostsService: any;
  let provider: any;
  let ig: FakeInstagram;
  const files: Record<string, Buffer> = {};
  const SITE = 'https://files.example';
  const draw = (width: number, height: number, alpha = false) =>
    sharp({ create: { width, height, channels: alpha ? 4 : 3, background: alpha ? { r: 0, g: 0, b: 0, alpha: 0 } : '#3a7' } as any });

  beforeAll(async () => {
    const load = (file: string) => import(/* @vite-ignore */ file);
    ({ PostsService } = await load('../../database/prisma/posts/posts.service'));
    provider = new (await load('../../integrations/social/instagram.provider')).InstagramProvider();
    files['square.jpg'] = await draw(1080, 1080).jpeg().toBuffer();
    files['flat.png'] = await draw(1080, 1350, true).png().toBuffer();
    files['web.webp'] = await draw(1080, 1080).webp().toBuffer();
    files['phone.jpg'] = await draw(1080, 1440).jpeg().toBuffer();
    // as a phone saves it: lying down, with a note to turn it
    files['turned.jpg'] = await draw(1350, 1080).withMetadata({ orientation: 6 }).jpeg().toBuffer();
    files['banner.png'] = await draw(2400, 1000).png().toBuffer();
    files['huge.jpg'] = await sharp(Buffer.from(Array.from({ length: 2600 * 2600 * 3 }, (_, i) => (i * 7919 + (i >> 7) * 31) % 251)), { raw: { width: 2600, height: 2600, channels: 3 } }).jpeg({ quality: 100 }).toBuffer();
  }, 120000);

  beforeEach(() => {
    ig = new FakeInstagram();
    vi.stubGlobal('fetch', ig.fetch);
  });
  afterEach(() => vi.unstubAllGlobals());

  const channel = { id: 'ch', name: 'Owner', profile: 'owner.handle', providerIdentifier: 'instagram', internalId: IG_ID, token: 'page-token-1___user-token-1', organizationId: 'org', additionalSettings: '[]' };

  const world = (reachable = true) => {
    const saved: any[] = [];
    const library: any[] = [];
    const service = Object.assign(Object.create(PostsService.prototype), {
      _workspaceLimits: { mayUseOldComposer: () => undefined },
      refusePostsOfSchedule: async () => undefined,
      detachStaleAnchors: async () => undefined,
      startWorkflow: async () => undefined,
      _integrationManager: { getSocialIntegration: () => provider },
      _integrationService: { getIntegrationById: async () => channel },
      _mediaService: { saveFile: async (_org: string, name: string, path: string) => (library.push(path), { id: `m${library.length}`, name, path }) },
      _postRepository: {
        countPostsOfOtherOrganizations: async () => 0,
        createOrUpdatePost: async (_type: string, _org: string, _date: string, post: any) => (saved.push(structuredClone(post)), { posts: [{ id: 'p1' }] }),
      },
      storage: {
        isReachable: () => reachable,
        uploadFile: async ({ buffer }: { buffer: Buffer }) => {
          const name = `made${library.length}.jpeg`;
          files[name] = buffer;
          return { path: `${SITE}/${name}`, originalname: name };
        },
      },
      readPicture: async (url: string) => {
        const file = files[url.slice(SITE.length + 1)];
        if (!file) throw new Error('not there');
        return file;
      },
    });
    return { service, saved, library };
  };
  const post = (names: string[], pictures = ['square.jpg'], settings = {}) => ({
    integration: { id: 'ch' },
    group: 'g',
    settings: { __type: 'instagram', post_type: 'post', collaborators: names.map((label) => ({ label })), ...settings },
    value: [{ content: 'Planting day', image: pictures.map((name, i) => ({ id: `f${i}`, path: `${SITE}/${name}`, alt: 'Trees' })) }],
  });
  const problem = async (...args: Parameters<typeof post>) => {
    const [answer] = await world().service.validatePosts('org', [post(...args)]);
    return answer.valid === false ? answer.settingsError : answer.errors;
  };

  /** Steps of the frozen workflow: prepare, ask, finish. */
  const send = async (row: any) => {
    const details = [{ id: 'p1', message: row.value[0].content, settings: row.settings, media: row.value[0].image }];
    let [step]: any[] = await provider.postPending(IG_ID, channel.token, details, channel);
    for (let i = 0; i < 12 && step.status !== 'completed'; i++) {
      step = step.status === 'ready' ? await provider.finalizePost(channel.token, step.pendingData, channel) : await provider.checkPostStatus(channel.token, step.pendingData, channel);
    }
    return step;
  };
  const schedule = async (...args: Parameters<typeof post>) => {
    const { service, saved, library } = world();
    await service.createPost('org', { type: 'schedule', date: '2027-02-01T09:00:00', tags: [], posts: [post(...args)] }, 'WEB');
    return { row: saved[0], library };
  };

  it('D-220 goes out once with its three collaborators, and the invitations can be seen afterwards', async () => {
    expect(await problem(['@Grove.Friends', 'tree_club', 'gone.away'])).toBe(true);
    const { row } = await schedule(['@Grove.Friends', 'tree_club', 'gone.away']);
    const done = await send(row);
    expect(ig.publishCalls()).toBe(1);
    expect(ig.media[0].collaborators).toEqual(['grove.friends', 'tree_club', 'gone.away']);
    ig.answers['grove.friends'] = 'Accepted';
    ig.answers['gone.away'] = 'declined';
    const { service } = world();
    const at = new Date();
    service._postRepository.getPostById = async () => ({ id: 'p1', state: 'PUBLISHED', releaseId: done.postId, content: '<p>Planting day</p>', settings: JSON.stringify(row.settings), publishDate: at, integration: channel });
    expect(await service.getCollaborators('org', 'p1')).toEqual({
      platformName: 'Instagram',
      statuses: [{ name: 'grove.friends', status: 'accepted' }, { name: 'tree_club', status: 'waiting' }, { name: 'gone.away', status: 'not_listed' }],
    });
  });

  it('D-220 asks nothing about a post without collaborators, one that is not out, or a channel that was removed', async () => {
    const { service } = world();
    const row = { id: 'p1', state: 'PUBLISHED', releaseId: '1', content: 'x', settings: JSON.stringify({ collaborators: [{ label: 'a' }] }), publishDate: new Date(), integration: channel };
    for (const over of [{ settings: '{}' }, { state: 'QUEUE' }, { releaseId: null }, { releaseId: 'missing' }, { integration: { ...channel, deletedAt: new Date() } }]) {
      service._postRepository.getPostById = async () => ({ ...row, ...over });
      expect(await service.getCollaborators('org', 'p1')).toEqual({ platformName: 'Instagram', statuses: [] });
    }
    expect(ig.calls).toEqual([]);
  });

  it('D-220 a name that Instagram does not accept: nothing is posted, and the message says which names it was about', async () => {
    ig.refusedNames = ['not.there'];
    for (const pictures of [['square.jpg'], ['square.jpg', 'square.jpg']]) {
      const { row } = await schedule(['grove.friends', 'not.there'], pictures);
      await expect(send(row)).rejects.toMatchObject({ type: 'bad_body', message: expect.stringMatching(/one of these.*@grove\.friends, @not\.there.*Nothing was posted/) });
    }
    const { row } = await schedule(['not.there']);
    await expect(send(row)).rejects.toMatchObject({ message: expect.stringMatching(/did not accept @not\.there as a collaborator.*Nothing was posted/) });
    expect(ig.publishCalls()).toBe(0);
  });

  it('D-220 names that cannot work are refused in the editor', async () => {
    expect(await problem(['a', 'b', 'c', 'd'])).toMatch(/at most 3 collaborators.*You named 4/);
    expect(await problem(['Grove Friends!'])).toMatch(/"friends!" is not an Instagram username/);
    // one name twice is one name
    expect(await problem(['a', '@A', 'b', 'c'])).toBe(true);
  });

  it('D-220 a story with collaborators is refused, not sent without them', async () => {
    expect(await problem(['grove.friends'], ['square.jpg'], { post_type: 'story' })).toMatch(/story cannot have collaborators/);
    expect(await problem([], ['phone.jpg'], { post_type: 'story' })).toBe(true);
  });

  it('D-220 a picture that is no JPEG becomes one when the post is scheduled, white where it was see-through', async () => {
    for (const name of ['flat.png', 'web.webp']) {
      expect(await problem([], [name])).toBe(true);
      const { row, library } = await schedule([], [name]);
      const [picture] = row.value[0].image;
      expect(picture).toMatchObject({ id: 'm1', path: library[0], alt: 'Trees' });
      const made = await sharp(files[picture.path.slice(SITE.length + 1)]).metadata();
      expect(made.format).toBe('jpeg');
    }
    const { row } = await schedule([], ['flat.png']);
    const { channels } = await sharp(files[row.value[0].image[0].path.slice(SITE.length + 1)]).stats();
    expect(channels.map((c) => Math.round(c.mean))).toEqual([255, 255, 255]);
  });

  it('D-220 a JPEG that is too large for Instagram is made smaller, any other goes out untouched', async () => {
    expect(files['huge.jpg'].length).toBeGreaterThan(8_000_000);
    const { row, library } = await schedule([], ['huge.jpg']);
    expect(files[row.value[0].image[0].path.slice(SITE.length + 1)].length).toBeLessThan(8_000_000);
    expect(library).toHaveLength(1);
    for (const name of ['square.jpg', 'turned.jpg']) {
      const same = await schedule([], [name]);
      expect(same.library).toEqual([]);
      expect(same.row.value[0].image[0].path).toBe(`${SITE}/${name}`);
    }
  });

  it('D-220 a shape that Instagram does not take is told before the post is scheduled', async () => {
    expect(await problem([], ['phone.jpg'])).toMatch(/Picture 1 is too tall for Instagram.*1080 x 1350/);
    expect(await problem([], ['banner.png'])).toMatch(/Picture 1 is too wide for Instagram/);
    expect(await problem([], ['turned.jpg'])).toBe(true);
    expect(await problem([], ['moving.gif'])).toMatch(/does not take GIFs/);
    // a picture that cannot be read here is left to Instagram
    expect(await problem([], ['gone.jpg'])).toBe(true);
  });

  it('D-220 where the files are on another machine, nothing is made that Instagram could not fetch', async () => {
    const { service, saved, library } = world(false);
    await service.createPost('org', { type: 'schedule', date: '2027-02-01T09:00:00', tags: [], posts: [post([], ['flat.png'])] }, 'WEB');
    expect(library).toEqual([]);
    expect(saved[0].value[0].image[0].path).toBe(`${SITE}/flat.png`);
  });

  it('D-220 a picture that cannot be converted stops the post instead of failing later', async () => {
    const { service, saved } = world();
    service.storage.uploadFile = async () => Promise.reject(new Error('disk full'));
    await expect(service.createPost('org', { type: 'schedule', date: '2027-02-01T09:00:00', tags: [], posts: [post([], ['flat.png'])] }, 'WEB')).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/Nothing was saved/) });
    expect(saved).toEqual([]);
  });

  it('D-220 a draft and a platform without such rules keep their files', async () => {
    const { service, library } = world();
    await service.createPost('org', { type: 'draft', date: '2027-02-01T09:00:00', tags: [], posts: [post([], ['flat.png'])] }, 'WEB');
    service._integrationManager.getSocialIntegration = () => ({});
    await service.createPost('org', { type: 'schedule', date: '2027-02-01T09:00:00', tags: [], posts: [post([], ['flat.png'])] }, 'WEB');
    expect(library).toEqual([]);
  });

  it('D-221 the shape of a carousel is that of its first picture, as Instagram crops the others to it', async () => {
    expect(await problem([], ['square.jpg', 'banner.png', 'phone.jpg'])).toBe(true);
    expect(await problem([], ['phone.jpg', 'square.jpg'])).toMatch(/Picture 1 is too tall/);
    expect(await problem([], ['square.jpg', 'moving.gif'])).toMatch(/does not take GIFs/);
  });

  it('D-221 a 4:5 crop that is a pixel off by rounding is a 4:5 crop', async () => {
    for (const [width, height] of [[1638, 2048], [819, 1024], [1080, 1351]]) {
      files['crop.jpg'] = await draw(width, height).jpeg().toBuffer();
      expect(await problem([], ['crop.jpg']), `${width} x ${height}`).toBe(true);
    }
  });

  it('D-221 a picture with too many pixels is told in the editor, and is not opened', async () => {
    // small files whose heads say 8000 x 8000: real ones take seconds on a busy computer
    const png = await draw(8, 8).png().toBuffer();
    png.writeUInt32BE(8000, 16);
    png.writeUInt32BE(8000, 20);
    // Node has it, its installed types do not yet
    png.writeUInt32BE((zlib as unknown as { crc32: (data: Buffer) => number }).crc32(png.subarray(12, 29)), 29);
    const jpg = await draw(8, 8).jpeg().toBuffer();
    const size = jpg.indexOf(Buffer.from([0xff, 0xc0])) + 5;
    jpg.writeUInt16BE(8000, size);
    jpg.writeUInt16BE(8000, size + 2);
    Object.assign(files, { 'vast.png': png, 'vast.jpg': jpg });
    expect(await problem([], ['square.jpg', 'vast.png'])).toMatch(/Picture 2 is too large to prepare \(8000 x 8000\)/);
    // it goes out as it is, so nothing is prepared
    expect(await problem([], ['vast.jpg'])).toBe(true);
    const { service, saved } = world();
    await expect(service.createPost('org', { type: 'schedule', date: '2027-02-01T09:00:00', tags: [], posts: [post([], ['vast.png'])] }, 'WEB')).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/Nothing was saved.*too large to prepare/) });
    expect(saved).toEqual([]);
  });

  const body = (...posts: unknown[]) => ({ type: 'schedule', date: '2027-02-01T09:00:00', tags: [], posts });

  it('D-221 X first, Instagram second, and its picture fails: X is not saved and not started', async () => {
    const { service, saved } = world();
    const started = vi.fn(async () => undefined);
    Object.assign(service, { startWorkflow: started });
    service._integrationManager.getSocialIntegration = (of: string) => (of === 'instagram' ? provider : {});
    service.storage.uploadFile = async () => Promise.reject(new Error('disk full'));
    const x = { integration: { id: 'x' }, group: 'g', settings: { __type: 'x' }, value: [{ content: 'Planting day', image: [] }] };
    await expect(service.createPost('org', body(x, post([], ['flat.png'])), 'WEB')).rejects.toMatchObject({ message: expect.stringMatching(/Nothing was saved/) });
    expect(saved).toEqual([]);
    expect(started).not.toHaveBeenCalled();
  });

  it('D-221 a full workspace is told so, and no file stays behind', async () => {
    const { service, saved, library } = world();
    const removed: string[] = [];
    const dropped: string[] = [];
    const keep = service._mediaService.saveFile;
    let n = 0;
    service.storage.removeFile = async (path: string) => void removed.push(path);
    service._mediaService.deleteMedia = async (_org: string, id: string) => void dropped.push(id);
    service._mediaService.saveFile = async (...args: unknown[]) => {
      if (++n === 2) throw new HttpException('Your workspace is full', 413);
      return keep(...args);
    };
    await expect(service.createPost('org', body(post([], ['flat.png', 'web.webp'])), 'WEB')).rejects.toMatchObject({ status: 413, message: 'Your workspace is full' });
    expect(saved).toEqual([]);
    // neither file stays on the disk, and the one before it leaves the library too
    expect(library).toHaveLength(1);
    expect(removed).toHaveLength(2);
    expect(new Set(removed).size).toBe(2);
    expect(removed).toContain(library[0]);
    expect(dropped).toEqual(['m1']);
  });

  it('D-221 one picture at a time over all requests, and when too many wait nothing is saved', async () => {
    let open = 0;
    let most = 0;
    let go = () => undefined as void;
    const gate = new Promise<void>((resolve) => (go = resolve));
    const one = () => {
      const made = world();
      made.service.readPicture = async () => {
        most = Math.max(most, ++open);
        await gate;
        open--;
        return files['flat.png'];
      };
      return made;
    };
    const worlds = Array.from({ length: 30 }, one);
    const ends = worlds.map(({ service }) => service.createPost('org', body(post([], ['flat.png'])), 'WEB').then(() => 'saved', (err: HttpException) => err));
    const editor = one().service.validatePosts('org', [post([], ['flat.png'])]);
    await vi.waitFor(async () => expect(await Promise.race([editor, 'waits'])).not.toBe('waits'));
    expect((await editor)[0].errors).toMatch(/[Tt]ry again in a minute/);
    go();
    const all = await Promise.all(ends);
    expect(most).toBe(1);
    const busy = all.filter((end) => end !== 'saved');
    expect(busy.length).toBeGreaterThan(0);
    for (const err of busy) expect(err).toMatchObject({ status: 503, message: expect.stringMatching(/Nothing was saved.*[Tt]ry again in a minute/) });
    expect(worlds.filter(({ saved }) => saved.length)).toHaveLength(all.length - busy.length);
    // and it is free again afterwards
    expect(await problem([], ['flat.png'])).toBe(true);
  });

  it('D-221 a workspace with many Instagram channels does not fill the queue by itself', async () => {
    const { service } = world();
    const answers = await service.validatePosts('org', Array.from({ length: 30 }, () => post([], ['square.jpg'])));
    expect(answers.map((a: { errors: unknown }) => a.errors)).toEqual(Array(30).fill(true));
  });

  it('D-221 no picture is read for a draft', async () => {
    const { service } = world();
    service.readPicture = vi.fn();
    const [answer] = await service.validatePosts('org', [post([], ['phone.jpg'])], 'draft');
    expect(answer.errors).toBe(true);
    expect(service.readPicture).not.toHaveBeenCalled();
  });

  it('D-221 reading a picture ends at the size of an upload and after 20 seconds', async () => {
    vi.stubEnv('DISABLE_SSRF_PROTECTION', 'true');
    const server = createServer((req, res) => {
      if (req.url === '/small') return void res.end('picture');
      // without a length, so only counting stops it; the other one never ends
      const timer = setInterval(() => res.write(req.url === '/big' ? Buffer.alloc(1024 * 1024) : '.'), 5);
      res.on('close', () => clearInterval(timer));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const read = (path: string) => PostsService.prototype.readPicture.call({}, `${at}${path}`);
    const limit = vi.spyOn(AbortSignal, 'timeout');
    try {
      expect(String(await read('/small'))).toBe('picture');
      expect(limit).toHaveBeenCalledWith(20_000);
      await PostsService.prototype.readPicture.call({}, `${at}/small`, 5_000);
      expect(limit).toHaveBeenLastCalledWith(5_000);
      await expect(read('/big')).rejects.toThrow(/maxContentLength/);
      limit.mockImplementation(() => {
        const stop = new AbortController();
        setTimeout(() => stop.abort(), 50);
        return stop.signal;
      });
      await expect(read('/slow')).rejects.toThrow();
    } finally {
      limit.mockRestore();
      vi.unstubAllEnvs();
      server.closeAllConnections();
      server.close();
    }
  });

  it('D-221 a file is what it contains, not what it is called: only JPEG, PNG and WebP are opened', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1080"><rect width="1080" height="1080"/></svg>';
    files['drawing.png'] = Buffer.from(svg);
    files['scan.png'] = await draw(1080, 1080).tiff().toBuffer();
    files['moving.png'] = await draw(1080, 1080).gif().toBuffer();
    for (const name of ['drawing.png', 'scan.png', 'moving.png']) {
      const words = name === 'moving.png' ? /does not take GIFs/ : /is not a JPEG, PNG or WebP/;
      expect(await problem([], ['square.jpg', name]), name).toMatch(words);
      const { service, saved, library } = world();
      await expect(service.createPost('org', body(post([], [name])), 'WEB'), name).rejects.toMatchObject({ status: 400, message: expect.stringMatching(words) });
      expect([saved, library]).toEqual([[], []]);
    }
  });

  describe('D-221 the pictures of one request have 40 seconds together', () => {
    const LATE = /Nothing was saved.*took too long/;
    const hanging = () => {
      let go = () => undefined as void;
      const gate = new Promise<void>((resolve) => (go = resolve));
      const made = world();
      const started = vi.fn(async () => undefined);
      Object.assign(made.service, { startWorkflow: started, readPicture: async () => (await gate, files['flat.png']) });
      return { ...made, started, go };
    };
    const create = (service: any, until: number) => service.createPost('org', body(post([], ['flat.png'])), 'WEB', false, until).then(() => 'saved', (err: HttpException) => err);

    it('D-221 afterwards nothing is saved and nothing started, also when the picture is ready later', async () => {
      const { service, saved, library, started, go } = hanging();
      expect(await create(service, Date.now() + 50)).toMatchObject({ status: 503, message: expect.stringMatching(LATE) });
      go();
      expect(await problem([], ['flat.png'])).toBe(true);
      expect([saved, library]).toEqual([[], []]);
      expect(started).not.toHaveBeenCalled();
    });

    it('D-222 a read that is stopped because the 40 seconds are over says so, not "Save it as a JPEG"', async () => {
      const { service, saved } = world();
      // a timer can go off a moment early
      service.readPicture = (_path: string, ms: number) => new Promise((_, reject) => setTimeout(() => reject(new Error('aborted')), ms - 5));
      expect(await create(service, Date.now() + 60)).toMatchObject({ status: 503, message: expect.stringMatching(LATE) });
      expect(saved).toEqual([]);
      const [answer] = await service.validatePosts('org', [post([], ['flat.png'])], undefined, Date.now() + 1_500);
      expect(answer.errors).toMatch(/took too long/);
      // the read that was given up ends, and the queue goes on
      expect(await problem([], ['flat.png'])).toBe(true);
    });

    it('D-221 storing a picture counts too', async () => {
      const { service, saved } = world();
      const upload = service.storage.uploadFile;
      service.storage.removeFile = async () => undefined;
      service._mediaService.deleteMedia = async () => undefined;
      service.storage.uploadFile = async (file: unknown) => (await new Promise((resolve) => setTimeout(resolve, 600)), upload(file));
      expect(await create(service, Date.now() + 500)).toMatchObject({ status: 503, message: expect.stringMatching(LATE) });
      expect(saved).toEqual([]);
    });

    it('D-221 a request that gives up while it waits gives its place back at once', async () => {
      const first = hanging();
      const running = create(first.service, Date.now() + 5_000);
      for (let round = 0; round < 3; round++) {
        const ends = await Promise.all(Array.from({ length: 19 }, () => create(world().service, Date.now() + 50)));
        for (const end of ends) expect(end).toMatchObject({ message: expect.stringMatching(LATE) });
      }
      const [answer] = await world().service.validatePosts('org', [post([], ['flat.png'])], undefined, Date.now() + 50);
      expect(answer.errors).toMatch(/took too long/);
      first.go();
      expect(await running).toBe('saved');
    });

    it('D-221 the check and the saving of one request share it', async () => {
      const file = './calendar-pictures';
      const { picturesUntil } = await import(/* @vite-ignore */ file);
      expect(Math.abs(picturesUntil() - Date.now() - 40_000)).toBeLessThan(50);
      for (const route of ['api/routes/posts.controller.ts', 'public-api/routes/v1/public.integrations.controller.ts']) {
        const text = readFileSync(join(__dirname, '../../../../../apps/backend/src', route), 'utf8');
        expect(text, route).toMatch(/const until = picturesUntil\(\);[\s\S]*?validatePosts\([^;]*until\s*\);[\s\S]*?createPost\([^;]*until\s*\);/);
      }
    });
  });

  describe('D-222 the assistant makes several posts in one call', () => {
    const DRAFT = { isPremium: false, shortLink: false, date: '2027-02-01T09:00:00', settings: [{ key: 'post_type', value: 'post' }] };
    const call = async (service: any, posts: { picture: string; type?: string }[]) => {
      const file = '../../chat/tools/integration.schedule.post';
      const { IntegrationSchedulePostTool } = await import(/* @vite-ignore */ file);
      const tool = new IntegrationSchedulePostTool(service, service._integrationService).run();
      const requestContext = new Map([['organization', JSON.stringify({ id: 'org' })]]);
      const socialPost = posts.map(({ picture, type = 'schedule' }, n) => ({ ...DRAFT, type, integrationId: 'ch', postsAndComments: [{ content: `<p>Post ${n + 1}</p>`, attachments: [`${SITE}/${picture}`] }] }));
      return (await tool.execute({ socialPost }, { requestContext })).output;
    };
    const assistant = () => {
      const made = world();
      let n = 0;
      made.service.storage.removeFile = async () => undefined;
      made.service._mediaService.deleteMedia = async () => undefined;
      made.service._postRepository.createOrUpdatePost = async (_type: string, _org: string, _date: string, post: any) => (made.saved.push(structuredClone(post)), { posts: [{ id: `saved${++n}` }] });
      return made;
    };

    it('D-222 a later picture fails: nothing is saved at all', async () => {
      const { service, saved } = assistant();
      const upload = service.storage.uploadFile;
      let n = 0;
      service.storage.uploadFile = async (file: unknown) => (++n === 2 ? Promise.reject(new Error('disk full')) : upload(file));
      expect(await call(service, [{ picture: 'flat.png' }, { picture: 'web.webp' }])).toEqual({ errors: expect.stringMatching(/Nothing was saved/) });
      expect(saved).toEqual([]);
    });

    it('D-222 a later post cannot be saved: the answer names the saved ones and says not to make them again', async () => {
      const { service, saved } = assistant();
      const save = service._postRepository.createOrUpdatePost;
      service._postRepository.createOrUpdatePost = async (...args: unknown[]) => (saved.length === 2 ? Promise.reject(new Error('connection to 10.0.0.1 lost')) : save(...args));
      const { errors } = await call(service, [{ picture: 'square.jpg' }, { picture: 'square.jpg' }, { picture: 'square.jpg' }, { picture: 'square.jpg' }]);
      expect(saved).toHaveLength(2);
      expect(errors).toMatch(/Post 3 of 4/);
      expect(errors).toMatch(/already saved.*do not make them again.*saved1.*saved2/i);
      // it is not known how far it came, and the reason inside is not for outside
      expect(errors).toMatch(/Look with postsListTool/);
      expect(errors).not.toMatch(/10\.0\.0\.1/);
    });

    it('D-222 our own refusal is told in its words, and that post was not saved', async () => {
      const { service, saved } = assistant();
      service._postRepository.countPostsOfOtherOrganizations = async () => (saved.length ? 1 : 0);
      const { errors } = await call(service, [{ picture: 'square.jpg' }, { picture: 'square.jpg' }]);
      expect(errors).toMatch(/Post 2 of 2 .*was not saved: Post not found.*Already saved.*saved1/);
      expect(errors).not.toMatch(/postsListTool|Not tried/);
    });

    it('D-222 a post that was not saved is never told as saved', async () => {
      const { service } = assistant();
      service._postRepository.createOrUpdatePost = async () => ({ posts: [] });
      expect(await call(service, [{ picture: 'square.jpg' }])).toEqual({ errors: expect.stringMatching(/Post 1 of 1 .*may have been saved/) });
    });

    it('D-224 a workspace that may not use the Calendar gets no picture made or stored', async () => {
      const { service, saved, library } = assistant();
      const upload = vi.spyOn(service.storage, 'uploadFile');
      service._workspaceLimits = { mayUseOldComposer: () => { throw new HttpException('In this workspace posts are written on the Schedule screen.', 403); } };
      expect(await call(service, [{ picture: 'flat.png' }])).toEqual({ errors: expect.stringMatching(/Schedule screen/) });
      expect(upload).not.toHaveBeenCalled();
      expect([saved, library]).toEqual([[], []]);
    });

    it('D-224 a check that breaks tells the assistant nothing from inside, and a refusal of ours its words', async () => {
      const { service, saved } = assistant();
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      service.validatePosts = async () => Promise.reject(new Error("Can't reach database server at `db.internal:5432`"));
      expect(await call(service, [{ picture: 'square.jpg' }])).toEqual({ errors: 'Failed to check the post' });
      service.validatePosts = async () => Promise.reject(new HttpException('Channel not found', 404));
      expect(await call(service, [{ picture: 'square.jpg' }])).toEqual({ errors: 'Channel not found' });
      expect(saved).toEqual([]);
    });

    it('D-222 all goes well: each picture is made once, a draft keeps its own, and each post has its picture', async () => {
      const { service, saved, library } = assistant();
      const read = vi.spyOn(service, 'readPicture');
      const output = await call(service, [{ picture: 'flat.png' }, { picture: 'flat.png', type: 'draft' }, { picture: 'web.webp' }]);
      expect(output.map((o: { postId: string }) => o.postId)).toEqual(['saved1', 'saved2', 'saved3']);
      expect(saved.map((post) => post.value[0].image[0].path)).toEqual([library[0], `${SITE}/flat.png`, library[1]]);
      // the check and the preparation, and not a third time when it is saved
      expect(read).toHaveBeenCalledTimes(4);
    });
  });

  it('D-221 asking for the invitations does not wait without end', async () => {
    const asked: (RequestInit | undefined)[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => (asked.push(init), ig.fetch(url, init)));
    await provider.collaboratorStatuses(channel, { releaseId: '1', content: 'x', publishDate: new Date(), settings: post(['a']).settings }).catch(() => undefined);
    expect(asked.length).toBeGreaterThan(0);
    for (const init of asked) expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('D-220 the other way to connect Instagram keeps the picture rules, and takes no collaborators', async () => {
    const file = '../../integrations/social/instagram.standalone.provider';
    const other = new (await import(/* @vite-ignore */ file)).InstagramStandaloneProvider();
    const pictures = [[{ path: `${SITE}/square.jpg` }]];
    expect(await other.checkValidity(pictures, post(['a']).settings)).toMatch(/connected through Facebook/);
    expect(await other.checkValidity(pictures, post([]).settings)).toBe(true);
    expect(other.pictureRules({ post_type: 'post' }, 2)).toEqual({ platform: 'instagram', format: 'carousel' });
  });

  it('D-220 a personal account is not offered when connecting, and the screen says what to do', async () => {
    vi.stubGlobal('fetch', async (url: string) => Response.json(String(url).includes('/me/accounts') ? { data: [{ id: 'page1', name: 'Grove', access_token: 't' }] } : { data: [] }));
    expect(await provider.pages('token___token')).toEqual([]);
    const screen = readFileSync(join(__dirname, '../../../../../apps/frontend/src/components/new-launch/providers/continue-provider/instagram/instagram.continue.tsx'), 'utf8');
    expect(screen).toMatch(/Personal accounts do not work here/);
    expect(screen).toMatch(/business or creator.*Facebook Page that you manage/);
    expect(screen).not.toMatch(/to Postiz|grant Postiz/);
  });

  it('D-220 the reason is readable in full on a phone: the message box grows with its text', () => {
    const box = readFileSync(join(__dirname, '../../../../react-shared-libraries/src/toaster/toaster.tsx'), 'utf8');
    expect(box).toMatch(/min-h-\[56px\]/);
    expect(box).not.toMatch(/[ ']h-\[56px\]/);
    expect(box).toMatch(/clearTimeout\(hide\)/);
  });
});
